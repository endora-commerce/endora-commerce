import { randomUUID } from 'crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { UnfinishedSettlementReadPort } from '@endora-commerce/contracts';
import type { SettlementDecisionView } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { AuditLogEntry, ModuleDisabledError } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AdminUser, Invoice, InvoiceLine, OrderItem, Refund, ReturnCase, ReturnCaseItem, TranslationBundle } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const RETURNS_MODULE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/modules/returns');

/** The refund method every attempt names, unless a test changes it. */
const METHOD = SEED_PAYMENT_METHOD_ID;

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

/**
 * Issue #2903 — a settlement moves money and issues documents before it can
 * commit its outcome. An attempt whose commit failed therefore leaves them
 * behind, and a retry must finish that settlement, never make another: what it
 * decided is stored before the money moves.
 */
describe('returns — a settlement finished after its commit failed (#2903)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    // The harness installs no bundle, so the envelope would answer the
    // written English sentence whatever the language (`settle-refund.test.ts`).
    await h.adminI18n.i18nService.installBundlesForModule('returns', RETURNS_MODULE_PATH, 'i18n');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await h.em().nativeDelete(TranslationBundle, { moduleId: 'returns' });
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  /** The admin's stored language, which the envelope translates a refusal into. */
  async function setAdminLanguage(value: string | null): Promise<string | null> {
    const em = h.em().fork();
    const user = await em.findOneOrFail(AdminUser, { id: TEST_ADMIN_ID });
    const before = user.preferredLanguage ?? null;
    user.preferredLanguage = value;
    await em.flush();
    return before;
  }

  /**
   * One Widget of 100.00 returned and received, on an order whose VAT invoice
   * is issued, so the settlement corrects it.
   */
  async function receivedCase(): Promise<{ caseId: string; itemId: string; orderItemId: string; orderId: string }> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const invoice = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(invoice.statusCode, invoice.body).toBe(201);
    return { ...(await returnOf(orderId, itemIds[0]!)), orderItemId: itemIds[0]!, orderId };
  }

  const itemsOf = async (orderId: string) =>
    (await withSystemScope('test: read the order', () => h.em().fork().find(OrderItem, { orderId }, { orderBy: { lineTotal: 'desc' } }))).map((i) => i.id);

  /** One unit of an order line, returned, authorized and received. */
  async function returnOf(orderId: string, orderItemId: string): Promise<{ caseId: string; itemId: string }> {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId, quantity: 1, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    expect((await admin('POST', `/api/v1/admin/returns/${detail.id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${detail.id}/transition`, { to: 'received' })).statusCode).toBe(200);
    return { caseId: detail.id, itemId: detail.items[0]!.id };
  }

  /** Approve `approved` of the 100.00 line, withholding the rest as a fee or as damages, or nothing at the full 100.00. */
  const settle = (caseId: string, itemId: string, approved: number, kind: 'damages' | 'fee' = 'fee') =>
    admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId: METHOD,
      lines: [
        approved >= 100
          ? { returnCaseItemId: itemId, approvedRefundAmount: approved }
          : { returnCaseItemId: itemId, approvedRefundAmount: approved, deductionKind: kind, deductionReason: 'Scratched housing' },
      ],
    });

  /** The next `return.settled` Command fails, as a commit that could not be written. */
  function failNextCommit(): void {
    const bus = h.container.resolve<CommandBus>('commandBus');
    const run = bus.run.bind(bus);
    let failed = false;
    vi.spyOn(bus, 'run').mockImplementation(async (command) => {
      if (command.action === 'return.settled' && !failed) {
        failed = true;
        throw new Error('test: the settlement commit failed');
      }
      return run(command);
    });
  }

  /** The case, its refunds, and every correction and debit note of the order, as stored. */
  async function state(caseId: string, orderId: string) {
    const stored = await withSystemScope('test: read the case and its documents', async () => {
      const em = h.em().fork();
      const rc = await em.findOneOrFail(ReturnCase, { id: caseId });
      const items = await em.find(ReturnCaseItem, { returnCaseId: caseId });
      const corrections = await em.find(Invoice, { orderId, kind: 'correction' });
      const lines = await em.find(InvoiceLine, { invoiceId: { $in: corrections.map((c) => c.id) } }, { orderBy: { ordinal: 'asc' } });
      return {
        statusCode: rc.statusCode,
        approved: items.map((it) => it.approvedRefundAmount),
        refunds: (await em.find(Refund, { returnCaseId: caseId })).map((r) => [r.amount, r.correctiveInvoiceId]),
        corrections: corrections.map((c) => ({ id: c.id, number: c.number, total: c.total, net: c.netTotal, reason: c.correctionReason })),
        lines: lines.map((l) => [l.name, l.quantity, l.netValue, l.grossValue]),
      };
    });
    const notes = await admin('GET', `/api/v1/admin/debit-notes?filter[returnCaseId]=${caseId}`);
    expect(notes.statusCode, notes.body).toBe(200);
    return { ...stored, notes: (notes.json() as { data: unknown[] }).data.length };
  }

  /** Attempt 1: a fee of 50.00 on the 100.00 line; refund and correction are made, the commit fails. */
  async function failedAttempt() {
    const seeded = await receivedCase();
    failNextCommit();
    const failed = await settle(seeded.caseId, seeded.itemId, 50);
    expect(failed.statusCode, failed.body).toBe(500);
    vi.restoreAllMocks();
    const before = await state(seeded.caseId, seeded.orderId);
    expect(before.statusCode).toBe('received');
    expect(before.refunds).toEqual([]);
    expect(before.corrections).toEqual([expect.objectContaining({ total: '50.00' })]);
    expect(before.notes).toBe(0);
    const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort');
    return { ...seeded, before, refund: vi.spyOn(refundPort, 'refund') };
  }

  type Body = Parameters<typeof admin>[2];
  const post = (caseId: string, body: Body) => admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, body);
  const errorOf = (res: { json(): unknown }) => (res.json() as ErrorBody).error;
  const line = (itemId: string, approved: number, extra: object = { deductionKind: 'fee', deductionReason: 'Scratched housing' }) => ({
    returnCaseItemId: itemId,
    approvedRefundAmount: approved,
    ...(approved < 100 ? extra : {}),
  });

  /** The decision as stored, straight from the row. */
  const decisionOf = (caseId: string) =>
    withSystemScope('test: read the stored decision', async () => {
      const rc = await h.em().fork().findOneOrFail(ReturnCase, { id: caseId });
      return { decision: rc.settlementDecision ?? null, decidedAt: rc.settlementDecidedAt ?? null };
    });
  const writeDecision = (caseId: string, settlementDecision: unknown, settlementDecidedAt: Date | null) =>
    withSystemScope('test: write a stored decision', () =>
      h.em().fork().nativeUpdate(ReturnCase, { id: caseId }, { settlementDecision, settlementDecidedAt }),
    );
  const auditOf = (caseId: string) =>
    withSystemScope('test: read the audit log', async () =>
      (await h.em().fork().find(AuditLogEntry, { objectType: 'return_case', objectId: caseId }, { orderBy: { actedAt: 'asc' } }))
        .filter((e) => e.action.startsWith('return.settle'))
        .map((e) => ({ action: e.action, after: e.stateAfter as Record<string, unknown> | null })),
    );
  const creditSpy = () =>
    vi.spyOn(h.container.resolve<{ creditFromReturn: (...args: unknown[]) => unknown }>('creditTopupPort'), 'creditFromReturn');

  it('does not pay a second time when the refund is retried as store credit, a replacement or to another method', async () => {
    const { caseId, itemId, orderId, before, refund } = await failedAttempt();
    const credit = creditSpy();
    const language = await setAdminLanguage('pl');
    try {
      for (const body of [
        { resolutionType: 'credit', lines: [line(itemId, 50)] },
        { resolutionType: 'replacement', lines: [] },
        { resolutionType: 'refund', refundPaymentMethodId: randomUUID(), lines: [line(itemId, 50)] },
        { resolutionType: 'refund', refundPaymentMethodId: METHOD, lines: [line(itemId, 70)] },
        { resolutionType: 'refund', refundPaymentMethodId: METHOD, lines: [line(itemId, 100)] },
        { resolutionType: 'refund', refundPaymentMethodId: METHOD, lines: [line(itemId, 50, { deductionKind: 'damages', deductionReason: 'Broken' })] },
      ]) {
        const res = await post(caseId, body);
        expect(res.statusCode, res.body).toBe(409);
        expect(errorOf(res).code).toBe('RETURN_SETTLEMENT_DECIDED');
        expect(errorOf(res).details).toMatchObject({
          code: 'refund',
          total: '50.00',
          currency: 'PLN',
          refundPaymentMethodId: METHOD,
          lines: [{ returnCaseItemId: itemId, approvedRefundAmount: '50.00', deductionKind: 'fee' }],
        });
        expect(errorOf(res).message).toContain('zwrot pieniędzy w kwocie 50.00 PLN');
      }
    } finally {
      await setAdminLanguage(language);
    }
    expect(credit).not.toHaveBeenCalled();
    expect(refund).not.toHaveBeenCalled();
    expect(await state(caseId, orderId)).toEqual(before);

    // What the case page sends back finishes it, on the document already issued.
    const prefill = await admin('GET', `/api/v1/admin/returns/${caseId}/settlement`);
    expect(prefill.statusCode, prefill.body).toBe(200);
    const decision = (prefill.json() as { data: { decision: SettlementDecisionView } }).data.decision;
    expect(decision).toMatchObject({
      resolutionType: 'refund',
      refundPaymentMethodId: METHOD,
      totalRefundAmount: 50,
      items: [{ returnCaseItemId: itemId, approvedRefundAmount: 50, deduction: { kind: 'fee', amount: 50, reason: 'Scratched housing' } }],
      moneyState: 'not_recorded',
    });
    const same = await post(caseId, {
      resolutionType: decision.resolutionType,
      refundPaymentMethodId: decision.refundPaymentMethodId!,
      createCorrectiveInvoice: decision.createCorrectiveInvoice,
      deliveryRefundAmount: decision.deliveryRefundAmount,
      surchargeRefundAmount: decision.surchargeRefundAmount,
      // No reason: it may have been erased, and the stored one is used.
      lines: decision.items.map((i) => ({
        returnCaseItemId: i.returnCaseItemId,
        approvedRefundAmount: i.approvedRefundAmount,
        ...(i.deduction ? { deductionKind: i.deduction.kind } : {}),
      })),
    });
    expect(same.statusCode, same.body).toBe(200);
    expect(refund).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount: 50, idempotencyKey: caseId }));
    const settled = await state(caseId, orderId);
    expect(settled).toMatchObject({ statusCode: 'resolved', approved: ['50.00'], refunds: [['50.00', before.corrections[0]!.id]] });
    expect(settled.corrections).toEqual(before.corrections);
    expect(settled.lines).toEqual(before.lines);
    expect(await decisionOf(caseId)).toEqual({ decision: null, decidedAt: null });
    expect((await auditOf(caseId)).map((e) => e.action)).toEqual(['return.settlement_decided', 'return.settled']);
  });

  it('repeats the stored amounts and day, recomputing nothing', async () => {
    const { caseId, itemId, orderItemId, orderId, before } = await failedAttempt();
    const decidedAt = (await decisionOf(caseId)).decidedAt!;
    // The order changed under the case: a recompute would refuse 50.00 now.
    await withSystemScope('test: move the order', () =>
      h.em().fork().nativeUpdate(OrderItem, { id: orderItemId }, { unitPrice: '10.00', lineTotal: '30.00' }),
    );
    const res = await settle(caseId, itemId, 50);
    expect(res.statusCode, res.body).toBe(200);
    expect(await state(caseId, orderId)).toMatchObject({ statusCode: 'resolved', approved: ['50.00'], corrections: before.corrections });
    const rc = await withSystemScope('test: read the case', () => h.em().fork().findOneOrFail(ReturnCase, { id: caseId }));
    expect(rc.resolvedAt).toEqual(decidedAt);
  });

  it('blocks the order\'s other case, the case\'s own changes and its workflow edge until it is finished', async () => {
    const { caseId, itemId, orderId, refund } = await failedAttempt();
    const other = await returnOf(orderId, (await itemsOf(orderId))[1]!);
    const rc = await withSystemScope('test: read the case', () => h.em().fork().findOneOrFail(ReturnCase, { id: caseId }));
    const graph = (await admin('GET', '/api/v1/admin/returns/statuses')).json() as {
      data: { transitions: Array<{ fromStatusCode: string; toStatusCode: string }> };
    };
    const pairs = graph.data.transitions.map((t) => ({ fromStatusCode: t.fromStatusCode, toStatusCode: t.toStatusCode }));
    const putPairs = (transitions: typeof pairs) =>
      h.app.inject({ method: 'PUT', url: '/api/v1/admin/returns/transitions', cookies: ADMIN_COOKIE, payload: { transitions } });

    const blocked = {
      'another case as a refund': await settle(other.caseId, other.itemId, 50),
      'another case as a replacement': await post(other.caseId, { resolutionType: 'replacement', lines: [] }),
      'a status change': await admin('POST', `/api/v1/admin/returns/${caseId}/transition`, { to: 'cancelled' }),
      'the refused-parcel mark': await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/returns/${caseId}/delivery-refused`,
        cookies: ADMIN_COOKIE,
        payload: { deliveryRefused: true },
      }),
      'the workflow edge': await putPairs(pairs.filter((p) => !(p.fromStatusCode === 'received' && p.toStatusCode === 'resolved'))),
    };
    for (const [what, res] of Object.entries(blocked)) {
      expect(res.statusCode, `${what}: ${res.body}`).toBe(409);
      expect(errorOf(res).code, what).toBe('RETURN_SETTLEMENT_UNFINISHED');
      expect(errorOf(res).details, what).toMatchObject({ reference: rc.rmaNumber, returnCaseId: caseId });
    }
    expect(refund).not.toHaveBeenCalled();
    // The same edges, saved again, are no change to the way there.
    expect((await putPairs(pairs)).statusCode).toBe(200);

    expect((await settle(caseId, itemId, 50)).statusCode).toBe(200);
    const after = await post(other.caseId, { resolutionType: 'replacement', lines: [] });
    expect(after.statusCode, after.body).toBe(200);
  });

  it('settles once when two attempts run at the same time', async () => {
    const { caseId, itemId, orderId } = await receivedCase();
    const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => Promise<unknown> }>('paymentRefundPort');
    const ask = refundPort.refund.bind(refundPort);
    let reached!: () => void;
    const atGateway = new Promise<void>((r) => (reached = r));
    const refund = vi.spyOn(refundPort, 'refund').mockImplementation(async (...args) => {
      reached();
      await new Promise((r) => setTimeout(r, 300));
      return ask(...args);
    });
    failNextCommit();
    const first = settle(caseId, itemId, 50);
    await atGateway;
    // Waits for the first, then reads what it decided.
    const [a, b] = await Promise.all([first, settle(caseId, itemId, 70)]);
    expect([a.statusCode, b.statusCode]).toEqual([500, 409]);
    expect(errorOf(b).code).toBe('RETURN_SETTLEMENT_DECIDED');
    expect(refund).toHaveBeenCalledTimes(1);
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(200);
    expect(await state(caseId, orderId)).toMatchObject({ statusCode: 'resolved', approved: ['50.00'], refunds: [['50.00', expect.any(String)]] });
  });

  it('refuses a decision it cannot read, and never settles the case anew', async () => {
    const { caseId, itemId, orderId, refund } = await failedAttempt();
    const { decision, decidedAt } = await decisionOf(caseId);
    const before = await state(caseId, orderId);
    for (const stored of [{ ...(decision as object), version: 2 }, { version: 1 }, null]) {
      await writeDecision(caseId, stored, decidedAt);
      for (const res of [await settle(caseId, itemId, 50), await admin('GET', `/api/v1/admin/returns/${caseId}/settlement`)]) {
        expect(res.statusCode, res.body).toBe(409);
        expect(errorOf(res).code).toBe('RETURN_SETTLEMENT_DECISION_UNREADABLE');
      }
    }
    expect(refund).not.toHaveBeenCalled();
    expect(await state(caseId, orderId)).toEqual(before);
  });

  it('takes the decision back when the money cannot have moved, and keeps it when it may have', async () => {
    const { caseId, itemId } = await receivedCase();
    const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => Promise<unknown> }>('paymentRefundPort');
    const refund = vi.spyOn(refundPort, 'refund');

    refund.mockResolvedValueOnce({ state: 'failed', failureReason: 'declined', nothingMoved: true });
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(502);
    expect((await decisionOf(caseId)).decision).toBeNull();

    refund.mockRejectedValueOnce(new HttpError(422, 'PAYMENT_REFUND_EXCEEDS_REMAINING', 'too much'));
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(422);
    expect((await decisionOf(caseId)).decision).toBeNull();

    refund.mockRejectedValueOnce(new ModuleDisabledError('payments'));
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(503);
    expect((await decisionOf(caseId)).decision).toBeNull();
    expect((await auditOf(caseId)).filter((e) => e.action === 'return.settlement_decision_dropped').map((e) => e.after)).toEqual([
      { cause: 'gateway_failed' },
      { cause: 'refused_before_payment' },
      { cause: 'refused_before_payment' },
    ]);

    refund.mockRejectedValueOnce(new Error('test: the gateway timed out'));
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(500);
    expect((await decisionOf(caseId)).decision).not.toBeNull();
    // Refused before the gateway this time, but the first attempt may have paid.
    const records = h.container.resolve<{ findByIdempotencyKey: (key: string) => Promise<unknown> }>('paymentRefundRecordReadPort');
    vi.spyOn(records, 'findByIdempotencyKey').mockResolvedValue({ amount: '50.00', currency: 'PLN', state: 'pending' });
    refund.mockRejectedValueOnce(new ModuleDisabledError('payments'));
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(503);
    expect((await decisionOf(caseId)).decision).not.toBeNull();
    expect(errorOf(await settle(caseId, itemId, 70)).code).toBe('RETURN_SETTLEMENT_DECIDED');
  });

  it('erases the reason inside the decision, and the settlement still finishes', async () => {
    const { caseId, itemId, orderId } = await failedAttempt();
    await h.container.resolve<{ eraseForAccount: (id: string) => Promise<number> }>('returnsErasureService').eraseForAccount(TEST_CUSTOMER_ID);
    const stored = await decisionOf(caseId);
    expect(JSON.stringify(stored.decision)).not.toContain('Scratched housing');
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(200);
    expect(await state(caseId, orderId)).toMatchObject({ statusCode: 'resolved', approved: ['50.00'] });
  });

  /** The same failure on a version that stored no decision: only the documents and the money remain. */
  async function oldAttempt() {
    const attempt = await failedAttempt();
    await writeDecision(attempt.caseId, null, null);
    return attempt;
  }

  it('finishes a case an older version left unfinished with the figures of the correction it issued', async () => {
    const { caseId, itemId, orderId, before, refund } = await oldAttempt();
    const issued = before.corrections[0]!;
    for (const body of [
      { resolutionType: 'refund', refundPaymentMethodId: METHOD, lines: [line(itemId, 70)] },
      { resolutionType: 'refund', refundPaymentMethodId: METHOD, lines: [line(itemId, 100)] },
      { resolutionType: 'refund', refundPaymentMethodId: METHOD, lines: [line(itemId, 50, { deductionKind: 'damages', deductionReason: 'Broken' })] },
      { resolutionType: 'replacement', lines: [] },
    ]) {
      const res = await post(caseId, body);
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res).code).toBe('RETURN_SETTLEMENT_DECIDED');
      expect(errorOf(res).details).toMatchObject({ code: 'correction', number: issued.number, total: '50.00', lineAmounts: 'Widget: 50.00 PLN' });
    }
    expect(refund).not.toHaveBeenCalled();

    // A cent of rounding is the operator's; the document's figure is used.
    const res = await settle(caseId, itemId, 49.99);
    expect(res.statusCode, res.body).toBe(200);
    expect(await state(caseId, orderId)).toMatchObject({
      statusCode: 'resolved',
      approved: ['50.00'],
      refunds: [['50.00', issued.id]],
      corrections: before.corrections,
    });
    // An order paid offline records no refund, so the operator said how it was paid.
    expect((await auditOf(caseId)).at(-1)).toMatchObject({
      action: 'return.settled',
      after: { resolutionType: 'refund', earlierAttempt: true, resolutionStatedByOperator: true },
    });
  });

  it('never lets an old case\'s recorded money go out another way or in another amount', async () => {
    const { caseId, itemId } = await oldAttempt();
    const credit = creditSpy();
    const records = h.container.resolve<{ findByIdempotencyKey: (key: string) => Promise<unknown> }>('paymentRefundRecordReadPort');
    vi.spyOn(records, 'findByIdempotencyKey').mockResolvedValue({ amount: '50.00', currency: 'PLN', state: 'pending' });
    const res = await post(caseId, { resolutionType: 'credit', lines: [line(itemId, 50)] });
    expect(res.statusCode, res.body).toBe(409);
    expect(errorOf(res).code).toBe('RETURN_SETTLEMENT_DECIDED');
    expect(credit).not.toHaveBeenCalled();
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(200);
    expect((await auditOf(caseId)).at(-1)!.after).not.toHaveProperty('resolutionStatedByOperator');
  });

  const filedEarlier = (caseId: string) =>
    withSystemScope('test: a case filed before decisions were stored', () =>
      h.em().fork().nativeUpdate(ReturnCase, { id: caseId }, { filedBeforeDecisions: true }),
    );

  it('settles no other case of the order before one an older version left unfinished', async () => {
    const { caseId, itemId, orderId } = await oldAttempt();
    await filedEarlier(caseId);
    const other = await returnOf(orderId, (await itemsOf(orderId))[1]!);
    for (const body of [
      { resolutionType: 'replacement', lines: [] },
      { resolutionType: 'refund', refundPaymentMethodId: METHOD, lines: [] },
    ]) {
      const res = await post(other.caseId, body);
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res).code).toBe('RETURN_SETTLEMENT_UNFINISHED');
      expect(errorOf(res).details).toMatchObject({ returnCaseId: caseId });
    }
    // Two such cases do not wait for each other: each is finished first of its own.
    await filedEarlier(other.caseId);
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(200);
    expect((await post(other.caseId, { resolutionType: 'replacement', lines: [] })).statusCode).toBe(200);
  });

  it.each(['payments', 'credit_limits', 'invoices'] as const)(
    'settles an older case only on the operator\'s word while %s is off and cannot say what was done',
    async (moduleId) => {
      const { caseId, orderId } = await receivedCase();
      const later = await returnOf(orderId, (await itemsOf(orderId))[1]!);
      await filedEarlier(caseId);
      const prefillOf = async (id: string) =>
        ((await admin('GET', `/api/v1/admin/returns/${id}/settlement`)).json() as { data: { earlierAttemptUnknownTo?: string[] } }).data
          .earlierAttemptUnknownTo;
      expect(await prefillOf(caseId)).toBeUndefined();

      await withModuleOff(moduleId, 'deactivated', async () => {
        expect(await prefillOf(caseId)).toEqual([moduleId]);
        const refused = await post(caseId, { resolutionType: 'replacement', lines: [] });
        expect(refused.statusCode, refused.body).toBe(409);
        expect(errorOf(refused).code).toBe('RETURN_EARLIER_ATTEMPT_UNKNOWN');
        expect(errorOf(refused).details).toMatchObject({ code: moduleId, modules: [moduleId], returnCaseId: caseId });

        const stated = await post(caseId, { resolutionType: 'replacement', lines: [], nothingDoneEarlier: true });
        expect(stated.statusCode, stated.body).toBe(200);
        expect((await auditOf(caseId)).at(-1)).toMatchObject({
          action: 'return.settled',
          after: { resolutionType: 'replacement', nothingEarlierStatedFor: [moduleId] },
        });
        // A case filed later, on an order with no older one left to settle, needs nothing.
        expect(await prefillOf(later.caseId)).toBeUndefined();
        expect((await post(later.caseId, { resolutionType: 'replacement', lines: [] })).statusCode).toBe(200);
      });
    },
  );

  it('refuses the operator\'s word that nothing was done when the correction was issued', async () => {
    const { caseId, itemId, before, orderId } = await oldAttempt();
    await filedEarlier(caseId);
    const credit = creditSpy();
    await withModuleOff('payments', 'deactivated', async () => {
      const prefill = (await admin('GET', `/api/v1/admin/returns/${caseId}/settlement`)).json() as { data: object };
      expect(prefill.data).toMatchObject({ earlierAttemptUnknownTo: ['payments'], earlierCorrectionIssued: true });
      const res = await post(caseId, { resolutionType: 'credit', lines: [line(itemId, 50)], nothingDoneEarlier: true });
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res).code).toBe('RETURN_EARLIER_ATTEMPT_UNKNOWN');
    });
    expect(credit).not.toHaveBeenCalled();
    expect(await state(caseId, orderId)).toEqual(before);
  });

  it('finishes a settlement decided without a correction once the order\'s invoice requires one', async () => {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const { caseId, itemId } = await returnOf(orderId, itemIds[0]!);
    const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => Promise<unknown> }>('paymentRefundPort');
    vi.spyOn(refundPort, 'refund').mockRejectedValueOnce(new Error('test: the process ended'));
    const body = { resolutionType: 'refund', refundPaymentMethodId: METHOD, lines: [line(itemId, 100)] };
    expect((await post(caseId, { ...body, createCorrectiveInvoice: false })).statusCode).toBe(500);
    const stored = (await decisionOf(caseId)).decision as object;
    await writeDecision(caseId, { ...stored, createCorrection: false }, new Date());
    // Issued while `invoices` was off for the settlement: seeded past the wait of the first invoice.
    vi.spyOn(h.container.resolve<UnfinishedSettlementReadPort>('unfinishedSettlementReadPort'), 'findForOrder').mockResolvedValue(null);
    const invoice = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(invoice.statusCode, invoice.body).toBe(201);
    vi.restoreAllMocks();

    const prefill = (await admin('GET', `/api/v1/admin/returns/${caseId}/settlement`)).json() as {
      data: { decision: { createCorrectiveInvoice: boolean } };
    };
    expect(prefill.data.decision.createCorrectiveInvoice).toBe(true);
    const res = await post(caseId, { ...body, createCorrectiveInvoice: prefill.data.decision.createCorrectiveInvoice });
    expect(res.statusCode, res.body).toBe(200);
    expect((await state(caseId, orderId)).corrections).toHaveLength(1);
  });

  it('takes the decision back on a repeat too, when the first attempt is known to have asked for no money', async () => {
    const { caseId, itemId } = await receivedCase();
    const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => Promise<unknown> }>('paymentRefundPort');
    const refund = vi.spyOn(refundPort, 'refund');
    // The process ended right after deciding: no refund is recorded.
    refund.mockRejectedValueOnce(new Error('test: the process ended'));
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(500);
    expect((await decisionOf(caseId)).decision).not.toBeNull();

    // Meanwhile the payment was refunded another way: the case is not stuck.
    refund.mockRejectedValueOnce(new HttpError(422, 'PAYMENT_REFUND_EXCEEDS_REMAINING', 'too much'));
    expect((await settle(caseId, itemId, 50)).statusCode).toBe(422);
    expect((await decisionOf(caseId)).decision).toBeNull();
    expect((await post(caseId, { resolutionType: 'replacement', lines: [] })).statusCode).toBe(200);
  });

  it('checks the correction again on a repeat before money that has not moved', async () => {
    const { caseId, itemId } = await receivedCase();
    const credit = creditSpy();
    credit.mockRejectedValueOnce(new Error('test: the process ended'));
    const body = { resolutionType: 'credit', lines: [line(itemId, 50)] };
    expect((await post(caseId, body)).statusCode).toBe(500);
    expect((await decisionOf(caseId)).decision).not.toBeNull();
    credit.mockClear();

    const corrections = h.container.resolve<{ validateCorrection: (...args: unknown[]) => Promise<void> }>('correctiveInvoicePort');
    vi.spyOn(corrections, 'validateCorrection').mockRejectedValueOnce(
      new HttpError(422, 'INVOICE_CORRECTION_TOTAL_EXCEEDS_LINES', 'corrected meanwhile'),
    );
    expect((await post(caseId, body)).statusCode).toBe(422);
    expect(credit).not.toHaveBeenCalled();
    expect((await decisionOf(caseId)).decision).toBeNull();
  });

  it('never decides a settlement whose way to its end is being taken away', async () => {
    const { caseId, itemId } = await receivedCase();
    const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => Promise<unknown> }>('paymentRefundPort');
    const refund = vi.spyOn(refundPort, 'refund');
    const connection = h.em().fork().getConnection();
    let settling!: ReturnType<typeof settle>;
    try {
      await connection.transactional(async (tx) => {
        // A change of the workflow under way: it holds the lock, and its write is not committed.
        await connection.execute(`select pg_advisory_xact_lock(hashtext('returns.workflow'))`, [], 'all', tx);
        await connection.execute(
          `delete from "return_status_transitions" where "from_status_code" = 'received' and "to_status_code" = 'resolved'`,
          [],
          'run',
          tx,
        );
        settling = settle(caseId, itemId, 50);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect((await decisionOf(caseId)).decision).toBeNull();
      });
      const res = await settling;
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res).code).toBe('INVALID_TRANSITION');
      expect((await decisionOf(caseId)).decision).toBeNull();
      expect(refund).not.toHaveBeenCalled();
    } finally {
      await resetReturnGraph(h.em());
    }
  });

  it('settles a replacement on a case with no correction as before', async () => {
    const { caseId, orderId } = await receivedCase();
    const res = await admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, { resolutionType: 'replacement', lines: [] });
    expect(res.statusCode, res.body).toBe(200);
    expect(await state(caseId, orderId)).toMatchObject({ statusCode: 'resolved', corrections: [], refunds: [] });
  });
});
