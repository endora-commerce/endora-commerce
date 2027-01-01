import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, type AdminUserRecord } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import type { QuoteReassignment } from '../commands/reassign-quote-request-command.js';
import { QuoteBulkAssignService } from './quote-bulk-assign-service.js';

/**
 * `specs/228-bulk-owner-reassignment/` (FR-019, FR-030) — what the selection action on quotes decides
 * around its Commands: a record's failure stops no other record, a module switched off once a quote
 * has moved does not hide it, and the bell never fails a request whose quotes have committed. Each
 * Command is scripted by quote id; what one decides is `commands/reassign-quote-request-command.test.ts`
 * and what the database adds is `backend/test/{contract,integration}/quote_requests/bulk-assign*`.
 */

const ACTOR = '00000000-0000-4000-8000-0000000228e1';
const A = '00000000-0000-4000-8000-0000000228e2';
const B = '00000000-0000-4000-8000-0000000228e3';
const D = '00000000-0000-4000-8000-0000000228e4';
const q = (n: number) => `00000000-0000-4000-8000-${String(228_000 + n).padStart(12, '0')}`;

type Script = QuoteReassignment | Error;

const person = (id: string, extra: Partial<AdminUserRecord> = {}) =>
  ({ id, firstName: 'Person', lastName: id.slice(-2), status: 'active', deletedAt: null, ...extra }) as AdminUserRecord;

function rig(script: Record<string, Script>, options: { people?: AdminUserRecord[]; findByIds?: () => Promise<AdminUserRecord[]> } = {}) {
  const people = options.people ?? [person(B), person(A), person(D), person(ACTOR)];
  const runWrite = vi.fn(async (command: { objectId: string }) => {
    const answer = script[command.objectId];
    if (answer === undefined) throw new Error(`unscripted ${command.objectId}`);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const bell = { record: vi.fn(async (_input: unknown) => ({}) as never) };
  const warn = vi.fn();
  const service = new QuoteBulkAssignService({
    admin: () => ({ commandDeps: {} as never, runWrite: runWrite as never }),
    adminUsers: {
      findById: async (id: string) => people.find((p) => p.id === id) ?? null,
      findByIds: options.findByIds ?? (async (ids: readonly string[]) => people.filter((p) => ids.includes(p.id))),
    },
    permissions: { listPermissions: async () => ['rfqs:handle'] },
    bell,
    isPresent: () => true,
    log: { warn },
  });
  const assign = (ids: readonly string[], expectedAdminUserId: string | null = A) =>
    service.assign(
      { adminUserId: ACTOR, isPlatformAdmin: true, roleLabel: 'Platform administrator' },
      { toAdminUserId: B, records: ids.map((id) => ({ id, expectedAdminUserId })) },
    );
  const told = () => bell.record.mock.calls.map(([input]) => (input as unknown as { targetAdminUserId: string }).targetAdminUserId);
  return { assign, runWrite, bell, warn, told };
}

const movedFrom = (holder: string | null): QuoteReassignment => ({ outcome: 'moved', previousAdminUserId: holder });

describe('QuoteBulkAssignService — per record (FR-019)', () => {
  it('turns a 404 into not_available and any other failure into could_not_change, logged with its error, and goes on', async () => {
    const failure = new Error('connection reset');
    const r = rig({
      [q(1)]: movedFrom(A),
      [q(2)]: failure,
      [q(3)]: new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.'),
      [q(4)]: movedFrom(A),
    });

    const result = await r.assign([q(1), q(2), q(3), q(4)]);

    expect(result.records).toEqual([
      { id: q(1), outcome: 'moved' },
      { id: q(2), outcome: 'skipped', reason: 'could_not_change' },
      { id: q(3), outcome: 'skipped', reason: 'not_available' },
      { id: q(4), outcome: 'moved' },
    ]);
    expect(r.warn).toHaveBeenCalledWith(expect.objectContaining({ err: failure, quoteRequestId: q(2) }), expect.any(String));
  });
});

describe('QuoteBulkAssignService — a module switched off during the batch', () => {
  it('ends the request as a single assignment would while nothing has moved', async () => {
    const off = new ModuleDisabledError('organizations');
    const r = rig({ [q(1)]: { outcome: 'unchanged' }, [q(2)]: off, [q(3)]: movedFrom(A) });

    await expect(r.assign([q(1), q(2), q(3)])).rejects.toBe(off);
    expect(r.runWrite).toHaveBeenCalledTimes(2);
    expect(r.bell.record).not.toHaveBeenCalled();
  });

  it('once a quote has moved, answers that record and every later one could_not_change, tries none of them, and tells about what moved', async () => {
    const off = new ModuleDisabledError('organizations');
    const r = rig({ [q(1)]: movedFrom(A), [q(2)]: off, [q(3)]: movedFrom(A) });

    const result = await r.assign([q(1), q(2), q(3)]);

    expect(result).toMatchObject({
      counts: { moved: 1, unchanged: 0, skipped: 2 },
      records: [
        { id: q(1), outcome: 'moved' },
        { id: q(2), outcome: 'skipped', reason: 'could_not_change' },
        { id: q(3), outcome: 'skipped', reason: 'could_not_change' },
      ],
    });
    expect(r.runWrite).toHaveBeenCalledTimes(2);
    expect(r.told().sort()).toEqual([A, B].sort());
    expect(r.warn).toHaveBeenCalledWith(expect.objectContaining({ err: off }), expect.any(String));
  });
});

describe('QuoteBulkAssignService — the bell (FR-030)', () => {
  it('tells the recipient and an active person replaced, never the actor or an inactive person', async () => {
    // Positive control first: with everybody active and nobody the actor, both are told.
    const control = rig({ [q(1)]: movedFrom(A), [q(2)]: movedFrom(D) });
    await control.assign([q(1), q(2)], null);
    expect(control.told().sort()).toEqual([A, B, D].sort());

    const r = rig(
      { [q(1)]: movedFrom(ACTOR), [q(2)]: movedFrom(D), [q(3)]: movedFrom(A) },
      { people: [person(B), person(ACTOR), person(D, { status: 'inactive' }), person(A, { deletedAt: new Date() })] },
    );
    await r.assign([q(1), q(2), q(3)], null);

    expect(r.told()).toEqual([B]);
  });

  it('tells each person once, however many of their quotes moved', async () => {
    const r = rig({ [q(1)]: movedFrom(A), [q(2)]: movedFrom(A), [q(3)]: movedFrom(A) });

    await r.assign([q(1), q(2), q(3)]);

    expect(r.told().sort()).toEqual([A, B].sort());
  });

  it.each([
    ['writing an entry fails', { bellFails: true }],
    ['reading the people fails', { findByIdsFails: true }],
  ])('answers the request when %s, and logs the error', async (_label, how) => {
    const failure = new Error('bell down');
    const r = rig(
      { [q(1)]: movedFrom(A) },
      'findByIdsFails' in how ? { findByIds: async () => Promise.reject(failure) } : {},
    );
    if ('bellFails' in how) r.bell.record.mockRejectedValue(failure);

    const result = await r.assign([q(1)]);

    expect(result.records).toEqual([{ id: q(1), outcome: 'moved' }]);
    expect(r.warn).toHaveBeenCalledWith(expect.objectContaining({ err: failure }), expect.any(String));
  });
});
