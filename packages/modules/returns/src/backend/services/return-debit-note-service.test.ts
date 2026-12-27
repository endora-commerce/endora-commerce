import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { returnCaseOrderLockKey } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { HttpError } from '@endora-commerce/platform/http';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { ReturnDebitNoteService, type ReturnDebitNoteServiceDeps } from './return-debit-note-service.js';

/**
 * Issue #2787 (PR 3) — the operator's *Issue debit note* on a case whose note
 * failed at settlement, or was not issued because `invoices` was off. Under
 * the order's returns lock, as a settlement holds it; from what the
 * settlement stored of each line's damages; recorded through the Command
 * `return_case.debit_note.record`.
 */
const CASE_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const ORDER_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const NOTE = { id: 'aaaaaaaa-0000-4000-8000-0000000000d1', number: 'NK 1/2026' };

function harness(over: { rc?: Record<string, unknown>; available?: boolean; lockError?: unknown } = {}) {
  const rc: Record<string, unknown> = {
    id: CASE_ID,
    kind: 'return',
    orderId: ORDER_ID,
    salesChannelId: 'aaaaaaaa-0000-4000-8000-000000000003',
    currency: 'PLN',
    rmaNumber: 'RMA-7',
    deliveryRefused: false,
    // 23:30 UTC on 20 December is 21 December in Warsaw.
    resolvedAt: new Date(Date.UTC(2026, 11, 20, 23, 30)),
    debitNoteOutcome: 'failed',
    debitNoteId: null,
    debitNoteNumber: null,
    ...over.rc,
  };
  const items = [
    { id: 'i-1', returnCaseId: CASE_ID, orderItemId: 'oi-1', productName: 'Bolt', deductionKind: 'damages', deductionAmount: '2.00', deductionReason: 'Scratched housing' },
    { id: 'i-2', returnCaseId: CASE_ID, orderItemId: 'oi-2', productName: 'Washer', deductionKind: 'fee', deductionAmount: '1.00', deductionReason: 'Opened' },
    { id: 'i-3', returnCaseId: CASE_ID, orderItemId: 'oi-3', productName: 'Nut', deductionKind: null, deductionAmount: null, deductionReason: null },
  ];
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const em = {
    findOne: vi.fn(async (entity: unknown) => (entity === ReturnCase ? rc : null)),
    find: vi.fn(async (entity: unknown) => (entity === ReturnCaseItem ? items : [])),
    getConnection: () => ({
      transactional: async <T,>(work: (lock: unknown) => Promise<T>) => work({}),
      execute: vi.fn(async (sql: string, params: unknown[]) => {
        executed.push({ sql, params });
        if (over.lockError && sql.includes('pg_advisory_xact_lock')) throw over.lockError;
        return [];
      }),
    }),
  };
  const deps = {
    emFactory: () => em as unknown as EntityManager,
    commandBus: {
      run: vi.fn(async (cmd: { action: string; run: (ctx: unknown) => Promise<{ result: unknown }> }) => {
        const out = await cmd.run({ em: { findOneOrFail: async () => rc, flush: async () => undefined } });
        return out.result;
      }),
    },
    debitNote: { validateForReturn: vi.fn(), validateNoNoteForReturn: vi.fn(), issueForReturn: vi.fn(async () => NOTE) },
    available: vi.fn(() => over.available ?? true),
    emailDebitNote: vi.fn(),
    resolveTimeZone: vi.fn(async () => 'Europe/Warsaw'),
  };
  const service = new ReturnDebitNoteService(deps as unknown as ReturnDebitNoteServiceDeps);
  return { service, rc, deps, executed };
}

describe('ReturnDebitNoteService — the operator issues a note that waits (#2787, PR 3)', () => {
  it('issues the note from the stored damages, and records it on the case', async () => {
    const { service, rc, deps } = harness();
    await expect(service.issueForCase(CASE_ID)).resolves.toEqual({ outcome: 'issued', id: NOTE.id, number: NOTE.number });
    // Issue #3284 — the case was settled before, so the buyer is told now.
    expect(deps.emailDebitNote).toHaveBeenCalledExactlyOnceWith(rc);
    expect(deps.debitNote.issueForReturn).toHaveBeenCalledWith({
      returnCaseId: CASE_ID,
      orderId: ORDER_ID,
      currency: 'PLN',
      rmaNumber: 'RMA-7',
      settledOn: '2026-12-21',
      lines: [{ orderItemId: 'oi-1', productName: 'Bolt', amount: '2.00', reason: 'Scratched housing' }],
    });
    expect(deps.commandBus.run).toHaveBeenCalledWith(expect.objectContaining({ action: 'return_case.debit_note.record' }));
    expect(rc).toMatchObject({ debitNoteOutcome: 'issued', debitNoteId: NOTE.id, debitNoteNumber: NOTE.number });
  });

  it('issues one that was unavailable, and marks a refused parcel’s', async () => {
    const { service, deps } = harness({ rc: { debitNoteOutcome: 'unavailable', deliveryRefused: true } });
    await service.issueForCase(CASE_ID);
    expect(deps.debitNote.issueForReturn).toHaveBeenCalledWith(expect.objectContaining({ deliveryRefused: true }));
  });

  it('holds the order’s returns lock, 15 s, and answers 409 while a settlement of the order holds it', async () => {
    const ok = harness();
    await ok.service.issueForCase(CASE_ID);
    expect(ok.executed.map((e) => e.params)).toEqual([['15s'], [returnCaseOrderLockKey(ORDER_ID)]]);
    const busy = harness({ lockError: Object.assign(new Error('lock timeout'), { code: '55P03' }) });
    await expect(busy.service.issueForCase(CASE_ID)).rejects.toMatchObject({ statusCode: 409, code: 'RETURN_SETTLEMENT_IN_PROGRESS' });
    expect(busy.deps.debitNote.issueForReturn).not.toHaveBeenCalled();
  });

  it('answers 409 debit_note_not_pending for a note issued, or a case that never had one', async () => {
    for (const outcome of ['issued', null]) {
      const { service, deps } = harness({ rc: { debitNoteOutcome: outcome } });
      await expect(service.issueForCase(CASE_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'INVALID_TRANSITION',
        details: { code: 'debit_note_not_pending' },
      });
      expect(deps.debitNote.issueForReturn).not.toHaveBeenCalled();
    }
  });

  it('is a presence answer while invoices is off, asking nothing', async () => {
    const { service, deps } = harness({ available: false });
    await expect(service.issueForCase(CASE_ID)).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(deps.debitNote.issueForReturn).not.toHaveBeenCalled();
  });

  it('answers a refusal of the note as it is, and records nothing', async () => {
    const { service, rc, deps } = harness();
    deps.debitNote.issueForReturn.mockRejectedValueOnce(new HttpError(422, 'VALIDATION_FAILED', 'No seller.'));
    await expect(service.issueForCase(CASE_ID)).rejects.toMatchObject({ statusCode: 422 });
    expect(deps.commandBus.run).not.toHaveBeenCalled();
    expect(rc['debitNoteOutcome']).toBe('failed');
  });

  it('answers 404 for an unknown or malformed case', async () => {
    const { service, deps } = harness();
    await expect(service.issueForCase('not-a-uuid')).rejects.toMatchObject({ statusCode: 404 });
    deps.emFactory().findOne = vi.fn(async () => null) as never;
    await expect(service.issueForCase(CASE_ID)).rejects.toMatchObject({ statusCode: 404 });
  });
});
