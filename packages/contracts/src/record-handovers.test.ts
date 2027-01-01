import { describe, expect, it } from 'vitest';
import {
  RECORD_SELECTION_MAX,
  planReassignmentDigest,
  recordSelectionAssignRequestSchema,
  recordSelectionReplaceRequestSchema,
} from './record-handovers.js';

const ACTOR = '00000000-0000-4000-8000-00000000a001';
const B = '00000000-0000-4000-8000-00000000b001';
const A = '00000000-0000-4000-8000-00000000c001';
const D = '00000000-0000-4000-8000-00000000d001';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const moved = (recordId: string, replaced: readonly string[], recordType = 'quote_request') => ({
  recordType,
  recordId,
  replacedAdminUserIds: replaced,
});
const visible = (...ids: string[]) => new Set(ids.map((value) => `quote_request:${value}`));
const counts = (plan: ReturnType<typeof planReassignmentDigest>) =>
  plan.map((entry) => ({ adminUserId: entry.adminUserId, role: entry.role, counts: Object.fromEntries(entry.counts) }));

describe('planReassignmentDigest (FR-030, SC-003)', () => {
  it('plans one entry for the recipient and one per replaced person, whatever the number of records', () => {
    const plan = planReassignmentDigest({
      actorAdminUserId: ACTOR,
      recipient: { adminUserId: B, active: true },
      replaced: [
        { adminUserId: A, active: true },
        { adminUserId: D, active: true },
      ],
      moved: [moved(id(1), [A]), moved(id(2), [A]), moved(id(3), [D]), moved(id(4), [A], 'crm_opportunity')],
      visibleToRecipient: new Set([...visible(id(1), id(2), id(3)), `crm_opportunity:${id(4)}`]),
    });

    expect(counts(plan)).toEqual([
      { adminUserId: B, role: 'recipient', counts: { quote_request: 3, crm_opportunity: 1 } },
      { adminUserId: A, role: 'replaced', counts: { quote_request: 2, crm_opportunity: 1 } },
      { adminUserId: D, role: 'replaced', counts: { quote_request: 1 } },
    ]);
  });

  it('counts for the recipient only what the recipient can see, and for a replaced person everything taken from them', () => {
    const plan = planReassignmentDigest({
      actorAdminUserId: ACTOR,
      recipient: { adminUserId: B, active: true },
      replaced: [{ adminUserId: A, active: true }],
      moved: [moved(id(1), [A]), moved(id(2), [A])],
      visibleToRecipient: visible(id(1)),
    });

    expect(counts(plan)).toEqual([
      { adminUserId: B, role: 'recipient', counts: { quote_request: 1 } },
      { adminUserId: A, role: 'replaced', counts: { quote_request: 2 } },
    ]);
  });

  it('tells nobody who is the actor', () => {
    const asRecipient = planReassignmentDigest({
      actorAdminUserId: B,
      recipient: { adminUserId: B, active: true },
      replaced: [{ adminUserId: A, active: true }],
      moved: [moved(id(1), [A])],
      visibleToRecipient: visible(id(1)),
    });
    const asReplaced = planReassignmentDigest({
      actorAdminUserId: A,
      recipient: { adminUserId: B, active: true },
      replaced: [{ adminUserId: A, active: true }],
      moved: [moved(id(1), [A])],
      visibleToRecipient: visible(id(1)),
    });

    expect(counts(asRecipient)).toEqual([{ adminUserId: A, role: 'replaced', counts: { quote_request: 1 } }]);
    expect(counts(asReplaced)).toEqual([{ adminUserId: B, role: 'recipient', counts: { quote_request: 1 } }]);
  });

  it('tells nobody who is inactive or removed', () => {
    const plan = planReassignmentDigest({
      actorAdminUserId: ACTOR,
      recipient: { adminUserId: B, active: false },
      // D was removed: no longer known, so not among the people the caller could name.
      replaced: [{ adminUserId: A, active: false }],
      moved: [moved(id(1), [A]), moved(id(2), [D])],
      visibleToRecipient: visible(id(1), id(2)),
    });

    expect(plan).toEqual([]);
  });

  it('writes one entry per person, also when a person is named twice or is the recipient as well', () => {
    const plan = planReassignmentDigest({
      actorAdminUserId: ACTOR,
      recipient: { adminUserId: B, active: true },
      replaced: [
        { adminUserId: A, active: true },
        { adminUserId: A, active: true },
        { adminUserId: B, active: true },
      ],
      moved: [moved(id(1), [A]), moved(id(2), [A, B])],
      visibleToRecipient: visible(id(1), id(2)),
    });

    expect(counts(plan)).toEqual([
      { adminUserId: B, role: 'recipient', counts: { quote_request: 2 } },
      { adminUserId: A, role: 'replaced', counts: { quote_request: 2 } },
    ]);
  });

  it('tells nobody to or from whom nothing moved', () => {
    const plan = planReassignmentDigest({
      actorAdminUserId: ACTOR,
      recipient: { adminUserId: B, active: true },
      replaced: [
        { adminUserId: A, active: true },
        { adminUserId: D, active: true },
      ],
      moved: [moved(id(1), [A])],
      visibleToRecipient: new Set(),
    });

    expect(counts(plan)).toEqual([{ adminUserId: A, role: 'replaced', counts: { quote_request: 1 } }]);
  });
});

describe('selection requests (FR-035)', () => {
  const records = (n: number) =>
    Array.from({ length: n }, (_, index) => ({ id: id(index + 1), expectedAdminUserId: null }));

  it.each([
    [0, false],
    [1, true],
    [RECORD_SELECTION_MAX, true],
    [RECORD_SELECTION_MAX + 1, false],
  ])('a selection of %i records is accepted: %s', (n, accepted) => {
    expect(recordSelectionAssignRequestSchema.safeParse({ toAdminUserId: B, records: records(n) }).success).toBe(accepted);
    expect(
      recordSelectionReplaceRequestSchema.safeParse({
        toAdminUserId: B,
        replaceAdminUserIds: [A],
        ids: records(n).map((record) => record.id),
      }).success,
    ).toBe(accepted);
  });

  it('refuses a record named twice', () => {
    const twice = [
      { id: id(1), expectedAdminUserId: A },
      { id: id(1), expectedAdminUserId: null },
    ];
    expect(recordSelectionAssignRequestSchema.safeParse({ toAdminUserId: B, records: twice }).success).toBe(false);
    expect(
      recordSelectionReplaceRequestSchema.safeParse({ toAdminUserId: B, replaceAdminUserIds: [A], ids: [id(1), id(1)] })
        .success,
    ).toBe(false);
  });

  it('reads every id lower-case, so one record or person in two cases is still one (spec 202 canonical ids)', () => {
    const upper = (value: string) => value.toUpperCase();
    const recordId = '00000000-0000-4000-8000-00000000abcd';
    const assign = recordSelectionAssignRequestSchema.parse({
      toAdminUserId: upper('00000000-0000-4000-8000-00000000b0ff'),
      records: [{ id: upper(recordId), expectedAdminUserId: upper('00000000-0000-4000-8000-00000000c0ff') }],
    });
    expect(assign).toEqual({
      toAdminUserId: '00000000-0000-4000-8000-00000000b0ff',
      records: [{ id: recordId, expectedAdminUserId: '00000000-0000-4000-8000-00000000c0ff' }],
    });
    const replace = recordSelectionReplaceRequestSchema.parse({ toAdminUserId: upper(B), replaceAdminUserIds: [upper(A)], ids: [upper(recordId)] });
    expect(replace).toEqual({ toAdminUserId: B, replaceAdminUserIds: [A], ids: [recordId] });

    const mixed = [
      { id: recordId, expectedAdminUserId: null },
      { id: upper(recordId), expectedAdminUserId: null },
    ];
    expect(recordSelectionAssignRequestSchema.safeParse({ toAdminUserId: B, records: mixed }).success).toBe(false);
    expect(
      recordSelectionReplaceRequestSchema.safeParse({ toAdminUserId: B, replaceAdminUserIds: [A], ids: [recordId, upper(recordId)] }).success,
    ).toBe(false);
    expect(
      recordSelectionReplaceRequestSchema.safeParse({ toAdminUserId: B, replaceAdminUserIds: [A, upper(A)], ids: [recordId] }).success,
    ).toBe(false);
    expect(
      recordSelectionReplaceRequestSchema.safeParse({ toAdminUserId: B, replaceAdminUserIds: [upper(B)], ids: [recordId] }).success,
    ).toBe(false);
  });

  it('refuses a replacement that names the recipient among the people replaced', () => {
    const body = { toAdminUserId: B, replaceAdminUserIds: [A, B], ids: [id(1)] };
    expect(recordSelectionReplaceRequestSchema.safeParse(body).success).toBe(false);
    expect(recordSelectionReplaceRequestSchema.safeParse({ ...body, replaceAdminUserIds: [] }).success).toBe(true);
  });
});
