import { describe, expect, it } from 'vitest';
import {
  quoteRequestHistoryEntrySchema,
  type AdminUserRecord,
  type QuoteRequestDelivery,
  type CustomerAccountRecord,
} from '@endora-commerce/contracts';
import type { QuoteRequestRevisionLine } from '../../entities/quote-request-revision.entity.js';
import { AUTOMATIC_ADMIN_CREATION_NOTE } from './constants.js';
import {
  adminActorDirectory,
  customerActorDirectory,
  partyIdsOf,
  predecessorsToRead,
  projectHistory,
  type HistoryAssignmentInput,
  type HistoryDirectory,
  type HistoryEventInput,
  type HistoryRevisionInput,
} from './history-projection.js';

/**
 * Feature 146, Phase 8 (T051) — the admin History read model: which stored
 * events merge into one entry (research R8, FR-011), who each entry is
 * attributed to (FR-017, FR-018, issue #283), what a modification changed
 * (FR-012) and what the actor mapper is allowed to copy (threat model T9).
 */

const ADMIN = 'b0000000-0000-4000-8000-000000000001';
const ADMIN_GONE = 'b0000000-0000-4000-8000-000000000002';
const A = 'c0000000-0000-4000-8000-00000000000a';
const B = 'c0000000-0000-4000-8000-00000000000b';
const CUSTOMER_GONE = 'c0000000-0000-4000-8000-0000000000ff';
const P = '11111111-1111-4111-8111-111111111111';
const SOURCE = 'd0000000-0000-4000-8000-000000000001';
const ORDER = 'e0000000-0000-4000-8000-000000000001';
const REV1 = 'f0000000-0000-4000-8000-000000000001';
const REV2 = 'f0000000-0000-4000-8000-000000000002';

let seq = 0;
function uuid(): string {
  seq += 1;
  return `a0000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
}

const T0 = Date.parse('2026-10-01T10:00:00.000Z');

function event(
  eventType: HistoryEventInput['eventType'],
  actor: { admin?: string; customer?: string; role?: string | null },
  payload: Record<string, unknown> = {},
  revisionId: string | null = null,
): HistoryEventInput {
  return {
    id: uuid(),
    eventType,
    actorAdminUserId: actor.admin ?? null,
    actorCustomerAccountId: actor.customer ?? null,
    actorRoleLabel: actor.role === undefined ? (actor.admin ? 'Sales representative' : actor.customer ? 'Customer' : null) : actor.role,
    payload: { type: eventType, ...payload },
    revisionId,
    createdAt: new Date(T0 + seq * 1000),
  };
}

function line(extra: Partial<QuoteRequestRevisionLine> = {}): QuoteRequestRevisionLine {
  return {
    productId: P,
    variantId: null,
    productName: 'Product P',
    productSlug: 'p',
    quantity: 10,
    desiredUnitPrice: 100,
    agreedUnitPrice: null,
    lineNote: null,
    lineCurrency: 'PLN',
    discountPercent: null,
    packagingUnitName: null,
    packagingUnitBaseQuantity: null,
    ...extra,
  };
}

function revision(id: string, revisionNumber: number, items: QuoteRequestRevisionLine[], previousRevisionId: string | null = null): HistoryRevisionInput {
  return { id, revisionNumber, previousRevisionId, headerNoteSnapshot: null, itemsSnapshot: items };
}

function adminRecord(id: string, extra: Partial<AdminUserRecord> = {}): AdminUserRecord {
  return {
    id,
    email: 'rep@example.test',
    firstName: 'Carol',
    lastName: 'Rep',
    adminRoleId: null,
    status: 'active',
    twoFactorEnabled: true,
    lastLoginAt: new Date(),
    preferredLanguage: null,
    avatarAssetId: null,
    bio: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...extra,
  };
}

function customerRecord(id: string, firstName: string, lastName: string, email: string): CustomerAccountRecord {
  return {
    id,
    organizationId: '00000000-0000-4000-8000-0000000000aa',
    email,
    firstName,
    lastName,
    organizationRoleId: '00000000-0000-4000-8000-0000000170b2',
    emailVerifiedAt: null,
    twoFactorEnabled: true,
    lastLoginAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    customFieldValues: { secret: 'x' },
    deletedAt: null,
    customerGroupId: null,
    subtreeRollupEnabled: false,
    blockedAt: null,
    blockReason: null,
    blockSource: null,
    blockedByAdminUserId: null,
    blockedByCustomerAccountId: null,
    deletionRequestedByAdminUserId: null,
    anonymizedAt: null,
    preferredLanguage: null,
  } as CustomerAccountRecord;
}

function directory(): HistoryDirectory {
  return {
    admins: adminActorDirectory([adminRecord(ADMIN)]),
    customers: customerActorDirectory([
      customerRecord(A, 'Alice', 'Asker', 'alice@example.test'),
      customerRecord(B, 'Bob', 'Boss', 'bob@example.test'),
    ]),
    variantLabels: new Map(),
  };
}

function project(events: HistoryEventInput[], revisions: HistoryRevisionInput[] = []) {
  const entries = projectHistory(events, revisions, directory());
  for (const entry of entries) {
    const parsed = quoteRequestHistoryEntrySchema.safeParse(entry);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  }
  return entries;
}

describe('projectHistory — pairing (research R8, FR-011)', () => {
  it('created + submitted by the same customer is one `submitted` entry', () => {
    const created = event('created', { customer: A }, {}, REV1);
    const submitted = event('submitted', { customer: A }, { itemCount: 1 }, REV1);
    const entries = project([created, submitted], [revision(REV1, 1, [line()])]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: created.id,
      eventIds: [created.id, submitted.id],
      kind: 'submitted',
      revisionNumber: 1,
      changes: null,
      occurredAt: created.createdAt.toISOString(),
    });
  });

  it('created (with source) + re-submitted is one `resubmitted` entry naming the source', () => {
    // `specs/219-quote-base-document/` (admin-api.md §6) — named when the reader may read it.
    const source = { id: SOURCE, businessId: 'Q-S', status: 'Pending' as const };
    const entries = projectHistory(
      [event('created', { customer: A }, { sourceRfqId: SOURCE }), event('re-submitted', { customer: A }, { sourceRfqId: SOURCE, newRfqId: uuid() })],
      [],
      directory(),
      new Map(),
      { base: source, derived: [], readable: new Map([[SOURCE, source]]), windowStart: null },
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'resubmitted', relatedQuoteRequestId: SOURCE, relatedQuote: source });
  });

  it('admin created + the automatic note is one `created_by_admin` entry and the note is dropped', () => {
    const entries = project([
      event('created', { admin: ADMIN }),
      event('note-added', { admin: ADMIN }, { note: AUTOMATIC_ADMIN_CREATION_NOTE }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'created_by_admin', note: null });
  });

  it('an operator-typed note after an admin create is kept as its own entry', () => {
    const entries = project([
      event('created', { admin: ADMIN }),
      event('note-added', { admin: ADMIN }, { note: 'Call before delivery' }),
    ]);
    expect(entries.map((e) => [e.kind, e.note])).toEqual([
      ['created', null],
      ['note_added', 'Call before delivery'],
    ]);
  });

  it('customer accepted revision + approved is one `accepted_by_customer` entry with the revision number', () => {
    const entries = project([
      event('customer-accepted-revision', { customer: A }, { revisionNumber: 3 }),
      event('approved', { customer: A }, { approvedBy: 'customer' }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'accepted_by_customer', revisionNumber: 3 });
  });

  it('customer rejected revision + canceled is one `rejected_by_customer` entry with the reason', () => {
    const entries = project([
      event('customer-rejected-revision', { customer: A }, { revisionNumber: 2, reason: 'Too expensive' }),
      event('canceled', { customer: A }, { canceledBy: 'customer', reason: 'Too expensive' }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'rejected_by_customer', reason: 'Too expensive', revisionNumber: 2 });
  });

  it('admin note + approved is one `approved` entry carrying the note', () => {
    const entries = project([
      event('note-added', { admin: ADMIN }, { note: 'Approved at list price' }),
      event('approved', { admin: ADMIN }, { approvedBy: 'admin' }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'approved', note: 'Approved at list price' });
  });

  it('a pair by different actors does not merge', () => {
    const entries = project([
      event('customer-accepted-revision', { customer: A }, { revisionNumber: 2 }),
      event('approved', { customer: B }, { approvedBy: 'customer' }),
    ]);
    expect(entries.map((e) => e.kind)).toEqual(['accepted_by_customer', 'approved']);
  });

  it('non-adjacent halves do not merge', () => {
    const entries = project([
      event('created', { customer: A }),
      event('note-added', { customer: A }, { note: 'x' }),
      event('submitted', { customer: A }),
    ]);
    expect(entries.map((e) => e.kind)).toEqual(['created', 'note_added', 'submitted']);
  });

  it('every other event is one entry: canceled (reason), expired, completed (order)', () => {
    const entries = project([
      event('canceled', { admin: ADMIN }, { canceledBy: 'admin', reason: 'Out of stock' }),
      event('expired', { role: 'System' }, { expiryDaysAtTime: 30 }),
      event('completed', { role: 'System' }, { orderId: ORDER }),
    ]);
    expect(entries.map((e) => e.kind)).toEqual(['canceled', 'expired', 'completed']);
    expect(entries[0]).toMatchObject({ reason: 'Out of stock' });
    expect(entries[2]).toMatchObject({ orderId: ORDER });
  });

  it('entries are ordered oldest first', () => {
    const late = event('expired', { role: 'System' });
    const early = event('canceled', { admin: ADMIN });
    early.createdAt = new Date(T0 - 1000);
    expect(project([late, early]).map((e) => e.kind)).toEqual(['canceled', 'expired']);
  });
});

describe('projectHistory — actors (FR-017, FR-018, US3)', () => {
  it('admin, customer, system and unknown actor kinds', () => {
    const entries = project([
      event('canceled', { admin: ADMIN, role: 'Platform administrator' }),
      event('note-added', { customer: A }, { note: 'hi' }),
      event('expired', { role: 'System' }),
      event('note-added', { role: 'Legacy role' }, { note: 'old' }),
    ]);
    expect(entries.map((e) => e.actor)).toEqual([
      { kind: 'admin', adminUserId: ADMIN, name: 'Carol Rep', recordedRole: 'Platform administrator' },
      { kind: 'customer', customerAccountId: A, name: 'Alice Asker', email: 'alice@example.test', recordedRole: 'Customer' },
      { kind: 'system' },
      { kind: 'unknown', recordedRole: 'Legacy role' },
    ]);
  });

  it('names organization administrator B — not requester A — on an acceptance of A\'s request (US3 #1)', () => {
    const entries = project([
      event('created', { customer: A }),
      event('submitted', { customer: A }),
      event('customer-accepted-revision', { customer: B }, { revisionNumber: 2 }),
      event('approved', { customer: B }, { approvedBy: 'customer' }),
    ]);
    expect(entries[1]?.actor).toMatchObject({ kind: 'customer', customerAccountId: B, name: 'Bob Boss', email: 'bob@example.test' });
  });

  it('an admin or account no port returned is named null — "unknown user" (FR-018)', () => {
    const entries = project([
      event('canceled', { admin: ADMIN_GONE }),
      event('note-added', { customer: CUSTOMER_GONE }, { note: 'x' }),
    ]);
    expect(entries.map((e) => e.actor)).toEqual([
      { kind: 'admin', adminUserId: ADMIN_GONE, name: null, recordedRole: 'Sales representative' },
      { kind: 'customer', customerAccountId: CUSTOMER_GONE, name: null, email: null, recordedRole: 'Customer' },
    ]);
  });
});

describe('projectHistory — modifications (FR-012, FR-013, R7)', () => {
  it('a modification lists the diff against the previous revision plus the validity change from the payload', () => {
    const before = '2026-10-31T00:00:00.000Z';
    const after = '2026-11-14T00:00:00.000Z';
    const entries = project(
      [event('modified', { admin: ADMIN }, { diff: [], validity: { before, after } }, REV2)],
      [revision(REV1, 1, [line({ quantity: 10 })]), revision(REV2, 2, [line({ quantity: 12 })], REV1)],
    );
    expect(entries[0]).toMatchObject({ kind: 'modified', revisionNumber: 2 });
    expect(entries[0]?.changes).toEqual([
      { kind: 'line_quantity', line: expect.objectContaining({ productId: P }), before: 10, after: 12 },
      { kind: 'validity', before, after },
    ]);
  });

  it('finds the previous revision by number when the link is missing', () => {
    const entries = project(
      [event('modified', { customer: A }, { diff: [] }, REV2)],
      [revision(REV1, 1, [line({ desiredUnitPrice: 100 })]), revision(REV2, 2, [line({ desiredUnitPrice: 95 })])],
    );
    expect(entries[0]?.changes?.map((c) => c.kind)).toEqual(['line_proposed_unit_price']);
  });

  it('a modification without listable changes has `changes: []` (FR-013); a pre-release one has no validity (US2 #8)', () => {
    const entries = project(
      [event('modified', { admin: ADMIN }, { diff: [] }, REV2)],
      [revision(REV1, 1, [line()]), revision(REV2, 2, [line()], REV1)],
    );
    expect(entries[0]?.changes).toEqual([]);
  });

  it('a malformed validity payload is ignored rather than passed through', () => {
    const entries = project(
      [event('modified', { admin: ADMIN }, { diff: [], validity: { before: 'yesterday', after: 42 } }, REV2)],
      [revision(REV1, 1, [line()]), revision(REV2, 2, [line()], REV1)],
    );
    expect(entries[0]?.changes).toEqual([]);
  });

  // `specs/192-quote-request-draft-share/` (R-10, FR-008) — the days of an
  // unshared quote, recorded on its `modified` event.
  it('lists the validity days an unshared quote will carry once shared', () => {
    const entries = project(
      [event('modified', { admin: ADMIN }, { diff: [], validityDays: { before: null, after: 30 } }, REV2)],
      [revision(REV1, 1, [line()]), revision(REV2, 2, [line()], REV1)],
    );
    expect(entries[0]?.changes).toEqual([{ kind: 'validity_days', before: null, after: 30 }]);
  });

  it('a malformed validity-days payload is ignored rather than passed through', () => {
    const entries = project(
      [event('modified', { admin: ADMIN }, { diff: [], validityDays: { before: 'x', after: -1 } }, REV2)],
      [revision(REV1, 1, [line()]), revision(REV2, 2, [line()], REV1)],
    );
    expect(entries[0]?.changes).toEqual([]);
  });

  it('non-modification entries carry `changes: null`', () => {
    expect(project([event('expired', { role: 'System' })])[0]?.changes).toBeNull();
  });
});

describe('actor mapper (threat model T9)', () => {
  it('copies only first and last name from an admin record', () => {
    const map = adminActorDirectory([adminRecord(ADMIN)]);
    expect(map.get(ADMIN)).toEqual({ name: 'Carol Rep' });
  });

  it('an admin with no name is named null', () => {
    expect(adminActorDirectory([adminRecord(ADMIN, { firstName: '', lastName: '' })]).get(ADMIN)).toEqual({ name: null });
  });

  it('copies only name and e-mail from a customer record', () => {
    const map = customerActorDirectory([customerRecord(A, 'Alice', 'Asker', 'alice@example.test')]);
    expect(map.get(A)).toEqual({ name: 'Alice Asker', email: 'alice@example.test' });
  });

  it('a history entry for an admin carries no e-mail, login, 2FA or status key anywhere', () => {
    const [entry] = project([event('canceled', { admin: ADMIN })]);
    const json = JSON.stringify(entry);
    for (const forbidden of ['email', 'lastLoginAt', 'twoFactorEnabled', 'status', 'rep@example.test']) {
      expect(json).not.toContain(forbidden);
    }
  });
});

describe('bounded revision reads', () => {
  it('asks for the predecessor of a modification\'s revision only — by link, else by number, unless loaded', () => {
    const REV3 = 'f0000000-0000-4000-8000-000000000003';
    const REV4 = 'f0000000-0000-4000-8000-000000000004';
    const LINKED = 'f0000000-0000-4000-8000-0000000000aa';
    const events = [
      event('created', { customer: A }, {}, REV1),
      event('modified', { admin: ADMIN }, {}, REV2),
      event('modified', { admin: ADMIN }, {}, REV4),
      event('approved', { admin: ADMIN }, {}, REV3),
    ];
    const loaded = [
      revision(REV1, 1, []),
      revision(REV2, 2, [], LINKED),
      revision(REV3, 3, []),
      revision(REV4, 4, []),
    ];
    // REV2 names its predecessor; REV4 does not, and number 3 is already
    // loaded; the created and approved events' revisions need none.
    expect(predecessorsToRead(events, loaded)).toEqual({ ids: [LINKED], numbers: [] });
    expect(predecessorsToRead(events, loaded.filter((r) => r.id !== REV3))).toEqual({ ids: [LINKED], numbers: [3] });
  });
});

describe('feature 153 — the quote PDF sent by e-mail (owner answer Q4)', () => {
  it('a pdf-sent event is one pdf_sent entry with its delivery; every other entry carries none', () => {
    const entries = projectHistory(
      [
        event('note-added', { admin: ADMIN }, { note: 'call back' }),
        event('pdf-sent', { admin: ADMIN }, {
          recipients: ['buyer@example.com', 'two@example.com'],
          templateId: 'f0000000-0000-4000-8000-0000000000aa',
          templateName: 'With discounts',
          language: 'pl-PL',
          message: 'Please see the offer.',
        }),
      ],
      [],
      directory(),
    );
    expect(entries.map((e) => e.kind)).toEqual(['note_added', 'pdf_sent']);
    expect(entries[0]!.delivery).toBeNull();
    expect(entries[1]).toMatchObject({
      kind: 'pdf_sent',
      actor: { kind: 'admin', adminUserId: ADMIN },
      note: null,
      delivery: {
        recipients: ['buyer@example.com', 'two@example.com'],
        templateName: 'With discounts',
        language: 'pl-PL',
        message: 'Please see the offer.',
      },
    });
    expect(quoteRequestHistoryEntrySchema.safeParse(entries[1]).success).toBe(true);
  });

  it('a hostile payload keeps what is readable', () => {
    const [entry] = projectHistory(
      [event('pdf-sent', { admin: ADMIN }, { recipients: ['ok@example.com', 7, null], templateName: 3, language: '', message: { x: 1 } })],
      [],
      directory(),
    );
    expect(entry!.delivery).toEqual({ recipients: ['ok@example.com'], templateName: null, language: null, message: null });
  });
});

describe('feature 162 — values a Sales Opportunity could not carry', () => {
  const OPPORTUNITY = 'f0000000-0000-4000-8000-0000000000bb';

  it('a custom-field-carry-skipped event is one system entry naming its source and every skipped key', () => {
    const entries = projectHistory(
      [
        event('note-added', { admin: ADMIN }, { note: 'call back' }),
        event('custom-field-carry-skipped', { role: 'System' }, {
          source: { entityType: 'opportunity', recordId: OPPORTUNITY, reference: 'OPP-000007' },
          skipped: [{ key: 'order_source', reason: 'value_invalid' }],
        }),
      ],
      [],
      directory(),
    );
    expect(entries.map((e) => e.kind)).toEqual(['note_added', 'custom_field_carry_skipped']);
    expect(entries[0]!.customFieldCarry).toBeNull();
    expect(entries[1]).toMatchObject({
      kind: 'custom_field_carry_skipped',
      actor: { kind: 'system' },
      customFieldCarry: {
        source: { entityType: 'opportunity', recordId: OPPORTUNITY, reference: 'OPP-000007' },
        skipped: [{ key: 'order_source', reason: 'value_invalid' }],
      },
    });
    expect(quoteRequestHistoryEntrySchema.safeParse(entries[1]).success).toBe(true);
  });

  it('a hostile payload keeps only well-formed skips, and a source that is not one reads as none', () => {
    const [entry] = projectHistory(
      [
        event('custom-field-carry-skipped', { role: 'System' }, {
          source: { entityType: 'order', recordId: 7 },
          skipped: [{ key: 'ok', reason: 'audience_mismatch' }, { key: 3, reason: 'value_invalid' }, { key: 'x', reason: 'other' }],
        }),
      ],
      [],
      directory(),
    );
    expect(entry!.customFieldCarry).toBeNull();
  });

  it('passes each skip’s label snapshot through, and a skip stored without one stays without (owner ruling 2026-10-21, V3)', () => {
    const label = { labelDefault: 'Order source', labels: { pl: 'Źródło zamówienia' } };
    const [entry] = projectHistory(
      [
        event('custom-field-carry-skipped', { role: 'System' }, {
          source: { entityType: 'opportunity', recordId: OPPORTUNITY, reference: 'OPP-000008' },
          skipped: [
            { key: 'order_source', reason: 'target_missing', label },
            { key: 'fair', reason: 'value_invalid' },
          ],
        }),
      ],
      [],
      directory(),
    );
    expect(entry!.customFieldCarry?.skipped).toEqual([
      { key: 'order_source', reason: 'target_missing', label },
      { key: 'fair', reason: 'value_invalid' },
    ]);
    expect(quoteRequestHistoryEntrySchema.safeParse(entry).success).toBe(true);
  });
});


describe('projectHistory — deliveries (`specs/179-rfq-and-customer-notifications/` FR-070)', () => {
  function delivery(id: string, displayName: string): QuoteRequestDelivery {
    return {
      id,
      channel: 'customer_email',
      recipient: { kind: 'customer', id: A, displayName },
      status: 'sent',
      attempts: 1,
      lastError: null,
      closedAt: '2026-11-12T10:00:00.000Z',
    };
  }

  it('attaches the deliveries of every event of an entry, by `eventIds`', () => {
    const created = event('created', { customer: A }, {}, REV1);
    const submitted = event('submitted', { customer: A }, { itemCount: 1 }, REV1);
    const first = delivery('d0000000-0000-4000-8000-000000000001', 'Alice Asker');
    const entries = projectHistory([created, submitted], [revision(REV1, 1, [line()])], directory(), new Map([[submitted.id, [first]]]));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.id).toBe(created.id);
    expect(entries[0]!.deliveries).toEqual([first]);
    expect(quoteRequestHistoryEntrySchema.safeParse(entries[0]).success).toBe(true);
  });

  it('an entry that notified nobody carries no `deliveries` key, and none without the map', () => {
    const canceled = event('canceled', { admin: ADMIN }, { reason: 'x' });
    const expired = event('expired', { role: 'System' });
    const entries = projectHistory([canceled, expired], [], directory(), new Map([[expired.id, [delivery('d0000000-0000-4000-8000-000000000002', 'Alice Asker')]]]));
    expect(entries[0]).not.toHaveProperty('deliveries');
    expect(entries[1]!.deliveries).toHaveLength(1);
    expect(projectHistory([canceled], [], directory())[0]).not.toHaveProperty('deliveries');
  });
});

/**
 * `specs/199-quote-request-parties/` T036 — the admin history shows every party a
 * `parties-changed` or `parties-filled` entry changed, before and after, by name where it is
 * known (an Organization by its display name, a contact by its full name), `null` = none. Other
 * entries carry no `parties` key.
 */
describe('projectHistory — party changes (199 T036)', () => {
  const BRANCH_A = '20000000-0000-4000-8000-00000000000a';
  const BRANCH_B = '20000000-0000-4000-8000-00000000000b';
  const PAYER = '20000000-0000-4000-8000-0000000000f1';
  const withNames = (): HistoryDirectory => ({
    ...directory(),
    parties: new Map([
      [BRANCH_A, 'Branch A'],
      [BRANCH_B, 'Branch B'],
      [PAYER, 'Payer SA'],
      [A, 'Alice Asker'],
    ]),
  });

  it('a parties-changed entry lists contact, branch and payer, before and after, named', () => {
    const changed = event('parties-changed', { admin: ADMIN }, {
      contact: { before: A, after: B },
      branch: { before: BRANCH_A, after: BRANCH_B },
      payer: { before: null, after: PAYER },
    });
    const [entry] = projectHistory([changed], [], withNames());
    expect(entry!.kind).toBe('parties_changed');
    expect(entry!.parties).toEqual([
      { party: 'contact', before: { id: A, name: 'Alice Asker' }, after: { id: B, name: null } },
      { party: 'branch', before: { id: BRANCH_A, name: 'Branch A' }, after: { id: BRANCH_B, name: 'Branch B' } },
      { party: 'payer', before: null, after: { id: PAYER, name: 'Payer SA' } },
    ]);
    expect(quoteRequestHistoryEntrySchema.safeParse(entry).success).toBe(true);
  });

  it('a fill lists the payer only; a malformed payload lists nothing; other kinds carry no key', () => {
    const filled = event('parties-filled', { admin: ADMIN }, { payer: { before: null, after: PAYER } });
    const odd = event('parties-changed', { admin: ADMIN }, { contact: 'nonsense', branch: { before: 1, after: 'x' } });
    const canceled = event('canceled', { admin: ADMIN }, { reason: 'x' });
    const [fill, bad, other] = projectHistory([filled, odd, canceled], [], withNames());
    expect(fill!.parties).toEqual([{ party: 'payer', before: null, after: { id: PAYER, name: 'Payer SA' } }]);
    expect(bad!.parties).toEqual([]);
    expect(other).not.toHaveProperty('parties');
  });
});

/**
 * Checkpoint A, security warn 1 — the ids to name are split by party: a payer is named under the
 * system scope (PQ-3 = A), a branch only when the operator reaches it, so the caller needs the
 * branch ids apart from the payer ids.
 */
describe('partyIdsOf — ids split by party (199 security warn 1)', () => {
  const BRANCH_X = '20000000-0000-4000-8000-0000000000a1';
  const BRANCH_Y = '20000000-0000-4000-8000-0000000000a2';
  const PAYER = '20000000-0000-4000-8000-0000000000f1';

  it('returns payers, branches and contacts apart, de-duplicated, skipping malformed ids', () => {
    const ids = partyIdsOf([
      event('parties-changed', { admin: ADMIN }, {
        contact: { before: A, after: B },
        branch: { before: BRANCH_X, after: BRANCH_Y },
        payer: { before: null, after: PAYER },
      }),
      event('parties-filled', { admin: ADMIN }, { payer: { before: null, after: PAYER }, branch: { before: 'nonsense', after: BRANCH_Y } }),
      event('modified', { admin: ADMIN }, { branch: { before: BRANCH_X, after: PAYER } }),
    ]);
    expect(ids).toEqual({ payers: [PAYER], branches: [BRANCH_X, BRANCH_Y], contacts: [A, B] });
  });
});

describe('219 — the chain in the admin history (FR-013, FR-014, FR-058; T012)', () => {
  const BASE = { id: 'c1000000-0000-4000-8000-000000000001', businessId: 'Q-1', status: 'Pending' as const };
  const DERIVED = { id: 'c1000000-0000-4000-8000-000000000002', businessId: 'Q-2', status: 'Created from admin' as const };
  const HIDDEN = 'c1000000-0000-4000-8000-000000000003';

  it('projects one derived_quote_created entry per readable derived quote, merged in time order', () => {
    const first = event('created', { admin: ADMIN });
    const later = event('note-added', { admin: ADMIN }, { note: 'later' });
    const entries = projectHistory([first, later], [], directory(), new Map(), {
      base: null,
      derived: [
        {
          quote: DERIVED,
          createdAt: new Date(first.createdAt.getTime() + 500),
          actorAdminUserId: ADMIN,
          actorCustomerAccountId: null,
          actorRoleLabel: 'Sales representative',
        },
      ],
      readable: new Map([[DERIVED.id, DERIVED]]),
      windowStart: null,
    });
    expect(entries.map((entry) => entry.kind)).toEqual(['created', 'derived_quote_created', 'note_added']);
    const projected = entries[1]!;
    // The role the creating administrator had, as every other admin entry names it (final review, note 10).
    expect(projected.actor).toEqual(entries[0]!.actor);
    expect(projected.occurredAt).toBe(new Date(first.createdAt.getTime() + 500).toISOString());
    expect(quoteRequestHistoryEntrySchema.parse(projected)).toEqual(projected);
  });

  it('leaves out a projected entry older than the window, and adds none for an unreadable quote', () => {
    const only = event('note-added', { admin: ADMIN }, { note: 'x' });
    const entries = projectHistory([only], [], directory(), new Map(), {
      base: null,
      derived: [{ quote: DERIVED, createdAt: new Date(only.createdAt.getTime() - 60_000), actorAdminUserId: ADMIN, actorCustomerAccountId: null }],
      readable: new Map([[DERIVED.id, DERIVED]]),
      windowStart: only.createdAt,
    });
    expect(entries.map((entry) => entry.kind)).toEqual(['note_added']);
    // A derived quote the caller may not read is never handed in; nothing names it.
    expect(JSON.stringify(projectHistory([only], [], directory()))).not.toContain(HIDDEN);
  });

  it('a superseded entry names the derived quote when readable, and only then', () => {
    const closed = event('superseded', { admin: ADMIN }, { type: 'superseded', supersededByRfqId: DERIVED.id });
    const readable = projectHistory([closed], [], directory(), new Map(), {
      base: null,
      derived: [],
      readable: new Map([[DERIVED.id, DERIVED]]),
      windowStart: null,
    });
    expect(readable[0]).toMatchObject({ kind: 'superseded', relatedQuote: DERIVED, relatedQuoteRequestId: null });
    const hidden = projectHistory([event('superseded', { admin: ADMIN }, { type: 'superseded', supersededByRfqId: HIDDEN })], [], directory());
    expect(hidden[0]).toMatchObject({ kind: 'superseded', relatedQuote: null, relatedQuoteRequestId: null });
    expect(JSON.stringify(hidden)).not.toContain(HIDDEN);
  });

  it('the creation and re-submission entries of B name A when readable; the id is withheld otherwise', () => {
    const created = event('created', { customer: A }, { type: 'created', sourceRfqId: BASE.id });
    const resubmitted = event('re-submitted', { customer: A }, { type: 're-submitted', sourceRfqId: BASE.id, newRfqId: uuid() });
    const seen = projectHistory([created, resubmitted], [], directory(), new Map(), {
      base: BASE,
      derived: [],
      readable: new Map([[BASE.id, BASE]]),
      windowStart: null,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind: 'resubmitted', relatedQuote: BASE, relatedQuoteRequestId: BASE.id });
    const unseen = projectHistory([created, resubmitted], [], directory(), new Map(), {
      base: null,
      hasBase: true,
      derived: [],
      readable: new Map(),
      windowStart: null,
    });
    expect(unseen[0]).toMatchObject({ kind: 'resubmitted', relatedQuote: null, relatedQuoteRequestId: null });
    expect(JSON.stringify(unseen)).not.toContain(BASE.id);
    const operator = projectHistory([event('created', { admin: ADMIN }, { type: 'created', baseRfqId: BASE.id })], [], directory(), new Map(), {
      base: BASE,
      derived: [],
      readable: new Map([[BASE.id, BASE]]),
      windowStart: null,
    });
    expect(operator[0]).toMatchObject({ kind: 'created', relatedQuote: BASE });
  });

  it('a quote with no base names no related quote on its creation: the key is absent, never null (null is out of reach)', () => {
    const entries = projectHistory([event('created', { admin: ADMIN })], [], directory(), new Map(), {
      base: null,
      hasBase: false,
      derived: [],
      readable: new Map(),
      windowStart: null,
    });
    expect(entries[0]!.kind).toBe('created');
    expect(entries[0]).not.toHaveProperty('relatedQuote');
  });
});

describe('228 — assignments in the admin history (FR-029, research R-12; T020)', () => {
  const FROM = 'b0000000-0000-4000-8000-0000000002a1';
  const TO = 'b0000000-0000-4000-8000-0000000002b1';
  const OPERATION = 'b0000000-0000-4000-8000-0000000002c1';
  const people = (): HistoryDirectory => ({
    ...directory(),
    admins: adminActorDirectory([
      adminRecord(ADMIN),
      adminRecord(FROM, { firstName: 'Ann', lastName: 'Former' }),
      adminRecord(TO, { firstName: 'Ben', lastName: 'Next' }),
    ]),
  });
  const assignment = (at: Date, extra: Partial<HistoryAssignmentInput> = {}): HistoryAssignmentInput => ({
    id: uuid(),
    occurredAt: at,
    actorAdminUserId: ADMIN,
    fromAdminUserId: FROM,
    toAdminUserId: TO,
    operationId: null,
    ...extra,
  });
  const withAssignments = (events: HistoryEventInput[], assignments: HistoryAssignmentInput[], windowStart: Date | null = null) =>
    projectHistory(events, [], people(), new Map(), { base: null, derived: [], readable: new Map(), windowStart, assignments });

  it('shows who was replaced by whom and who did it, in time order among the events', () => {
    const created = event('created', { admin: ADMIN });
    const note = event('note-added', { admin: ADMIN }, { note: 'later' });
    const entries = withAssignments(
      [created, note],
      [assignment(new Date(created.createdAt.getTime() + 500), { actorRoleLabel: 'Sales representative' })],
    );

    expect(entries.map((entry) => entry.kind)).toEqual(['created', 'assigned', 'note_added']);
    const assigned = entries[1]!;
    expect(assigned).toMatchObject({
      // Name and role, as the neighbouring entries show their author.
      actor: { kind: 'admin', adminUserId: ADMIN, name: 'Carol Rep', recordedRole: 'Sales representative' },
      assignment: {
        from: { adminUserId: FROM, name: 'Ann Former' },
        to: { adminUserId: TO, name: 'Ben Next' },
        operationId: null,
      },
    });
    expect(quoteRequestHistoryEntrySchema.parse(assigned)).toEqual(assigned);
  });

  it('marks an assignment that was part of a bulk change by its operation id, and names nobody for an empty side', () => {
    const created = event('created', { admin: ADMIN });
    const [, assigned] = withAssignments(
      [created],
      [assignment(new Date(created.createdAt.getTime() + 500), { fromAdminUserId: null, operationId: OPERATION })],
    );

    expect(assigned).toMatchObject({ kind: 'assigned', assignment: { from: null, to: { adminUserId: TO }, operationId: OPERATION } });
  });

  it('shows an assignment no person made as made by the system', () => {
    const created = event('created', { admin: ADMIN });
    const [, assigned] = withAssignments(
      [created],
      [assignment(new Date(created.createdAt.getTime() + 500), { actorAdminUserId: null, actorRoleLabel: null })],
    );

    expect(assigned).toMatchObject({ kind: 'assigned', actor: { kind: 'system' } });
  });

  it('leaves out an assignment older than the oldest event of a cut window', () => {
    const only = event('note-added', { admin: ADMIN }, { note: 'x' });
    const entries = withAssignments(
      [only],
      [assignment(new Date(only.createdAt.getTime() - 60_000)), assignment(new Date(only.createdAt.getTime() + 1))],
      only.createdAt,
    );

    expect(entries.map((entry) => entry.kind)).toEqual(['note_added', 'assigned']);
  });
});
