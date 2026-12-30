import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { EventBus } from '@endora-commerce/platform/events';
import type { CreditTopupPort, ReturnCaseDetail, ReturnRefundSettledEventV1, SettlementPrefill } from '@endora-commerce/contracts';
import type { CreditLimitService } from '../../../../packages/modules/credit_limits/src/backend/services/credit-limit-service.js';
import { CreditLimit, CreditLimitReservation, Order, Refund } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder, settleAsPreviewed } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * Issue #3377 — a return of an order bought on a credit limit first lowers what
 * is owed for the order. The limit rises, and money is paid out, only by what
 * the customer has paid.
 */
describe('returns — an order still owed on a credit limit (#3377)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const inScope = <T>(work: () => Promise<T>) => withSystemScope('test: credit limit debt', work);

  beforeEach(() =>
    inScope(async () => {
      const em = h.em().fork();
      const granted = { grantedAmount: '1000.00', currency: 'PLN' };
      const limit = await em.findOne(CreditLimit, { organizationId: TEST_ORGANIZATION_ID });
      if (limit) {
        Object.assign(limit, granted);
        await em.nativeUpdate(CreditLimitReservation, { creditLimitId: limit.id }, { status: 'released' });
      } else em.create(CreditLimit, { organizationId: TEST_ORGANIZATION_ID, ...granted });
      await em.flush();
    }),
  );

  const admin = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  const issueInvoice = async (orderId: string) => {
    const res = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { grossTotal: number; paidTotal: number } }).data;
  };

  /** An invoiced order of 300.00 — three units — bought on the limit; the reservation holds all of it. */
  async function orderOnCredit(invoiced = true): Promise<{ orderId: string; orderItemId: string; methodId: string }> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const methodId = await inScope(async () => {
      const em = h.em().fork();
      const order = await em.findOneOrFail(Order, { id: orderId });
      order.paymentMethodSnapshot = { code: 'credit', name: 'Credit limit', kind: 'credit_limit' };
      order.paymentStatus = 'deferred';
      await em.flush();
      const reserved = await em.transactional((tx) =>
        h.container
          .resolve<CreditLimitService>('creditLimitService')
          .reserve({ organizationId: TEST_ORGANIZATION_ID, orderId, amount: 300, currency: 'PLN', tx }),
      );
      expect(reserved.ok).toBe(true);
      return order.paymentMethodId;
    });
    if (invoiced) await issueInvoice(orderId);
    return { orderId, orderItemId: itemIds[0]!, methodId };
  }

  async function received(orderId: string, orderItemId: string, quantity = 1): Promise<string> {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId, quantity, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = (created.json() as { data: { id: string } }).data;
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
    return id;
  }

  const settle = (caseId: string, body: object) => settleAsPreviewed(h, caseId, { lines: [], ...body });
  const credit = { resolutionType: 'credit' };
  const refundTo = (refundPaymentMethodId: string) => ({ resolutionType: 'refund', refundPaymentMethodId });

  /** The limit, what is owed for the order, and what a buyer can still spend. */
  const standing = async (orderId: string) => {
    const facts = await inScope(async () => {
      const em = h.em().fork();
      const limit = await em.findOneOrFail(CreditLimit, { organizationId: TEST_ORGANIZATION_ID });
      const reservation = await em.findOneOrFail(CreditLimitReservation, { orderId });
      return { granted: limit.grantedAmount, owed: reservation.amount, status: reservation.status, reason: reservation.releasedReason ?? null };
    });
    const view = await h.app.inject({ method: 'GET', url: '/api/v1/me/credit-limit', cookies: CUSTOMER_COOKIE });
    return { ...facts, available: (view.json() as { data: { availableAmount: number } }).data.availableAmount };
  };
  const refundOf = async (caseId: string) => {
    const row = await inScope(() => h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }));
    return { state: row.settlementState, amount: row.amount, topup: row.creditLimitTopupApplied };
  };
  const payoutOf = async (caseId: string) =>
    ((await admin('GET', `/api/v1/admin/returns/${caseId}`)).json() as { data: ReturnCaseDetail }).data.refundPayout;
  const markPaid = async (orderId: string) => {
    const res = await admin('POST', `/api/v1/admin/orders/${orderId}/payment-status`, { to: 'paid' });
    expect(res.statusCode, res.body).toBe(200);
  };

  it.each([
    ['credit', () => credit, true],
    ['a refund to the credit limit', refundTo, false],
  ] as const)('settled as %s, lowers what is owed and leaves the limit', async (_label, body, topup) => {
    const { orderId, orderItemId, methodId } = await orderOnCredit();
    expect(await standing(orderId)).toMatchObject({ granted: '1000.00', owed: '300.00', available: 700 });

    const first = await received(orderId, orderItemId);
    const res = await settle(first, body(methodId));
    expect(res.statusCode, res.body).toBe(200);
    expect(await standing(orderId)).toEqual({ granted: '1000.00', owed: '200.00', status: 'active', reason: null, available: 800 });
    expect(await refundOf(first)).toEqual({ state: 'issued', amount: '100.00', topup });
    // Issue #905 — all of it lowered the debt, so nobody sends anything.
    expect(await payoutOf(first)).toBeUndefined();

    // A second return takes the rest, and the reservation ends with it.
    const second = await received(orderId, orderItemId, 2);
    expect((await settle(second, body(methodId))).statusCode).toBe(200);
    expect(await standing(orderId)).toEqual({ granted: '1000.00', owed: '0.00', status: 'released', reason: 'returned', available: 1000 });

    // Marked as paid afterwards, nothing is released a second time.
    await markPaid(orderId);
    expect(await standing(orderId)).toMatchObject({ granted: '1000.00', status: 'released', reason: 'returned', available: 1000 });
  });

  it('releases only the rest when the order is marked as paid after a return', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    expect((await settle(await received(orderId, orderItemId), credit)).statusCode).toBe(200);
    await markPaid(orderId);
    expect(await standing(orderId)).toEqual({ granted: '1000.00', owed: '200.00', status: 'released', reason: 'invoice_paid', available: 1000 });
  });

  it.each([
    ['lowered the debt', '300.00', 200],
    // 230.00 was paid: the return of 100.00 lowers the 70.00 still owed and pays 30.00 out, which its correction documents.
    ['took the rest of the debt of an order paid in part', '70.00', 230],
  ])('states paid on the VAT invoice what the customer paid, after a return that %s (#3764)', async (_label, owed, paidTotal) => {
    const { orderId, orderItemId, methodId } = await orderOnCredit(false);
    await inScope(() => h.em().fork().nativeUpdate(CreditLimitReservation, { orderId }, { amount: owed }));
    expect((await settle(await received(orderId, orderItemId), refundTo(methodId))).statusCode).toBe(200);
    await markPaid(orderId);
    const figures = await admin('GET', `/api/v1/admin/orders/${orderId}/refund-mark`);
    expect((figures.json() as { data: { received: string } }).data.received).toBe(`${paidTotal}.00`);
    expect((await issueInvoice(orderId)).paidTotal).toBe(paidTotal);
  });

  it('raises the limit, or pays out, for an order that was paid first', async () => {
    const { orderId, orderItemId, methodId } = await orderOnCredit();
    await markPaid(orderId);
    expect((await settle(await received(orderId, orderItemId), credit)).statusCode).toBe(200);
    expect(await standing(orderId)).toMatchObject({ granted: '1100.00', owed: '300.00', available: 1100 });

    const refund = vi.spyOn(h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort'), 'refund');
    expect((await settle(await received(orderId, orderItemId), refundTo(methodId))).statusCode).toBe(200);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    expect(await standing(orderId)).toMatchObject({ granted: '1100.00', available: 1100 });
  });

  it('raises the limit, or pays out, only by what was paid when less is owed than returned', async () => {
    const owe = (orderId: string, amount: string) =>
      inScope(() => h.em().fork().nativeUpdate(CreditLimitReservation, { orderId }, { amount }));
    const a = await orderOnCredit();
    await owe(a.orderId, '70.00');
    expect((await settle(await received(a.orderId, a.orderItemId), credit)).statusCode).toBe(200);
    expect(await standing(a.orderId)).toMatchObject({ granted: '1030.00', owed: '0.00', reason: 'returned', available: 1030 });

    const b = await orderOnCredit();
    await owe(b.orderId, '70.00');
    const refund = vi.spyOn(h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort'), 'refund');
    const caseId = await received(b.orderId, b.orderItemId);
    expect((await settle(caseId, refundTo(b.methodId))).statusCode).toBe(200);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 30 }));
    expect(await standing(b.orderId)).toMatchObject({ granted: '1030.00', owed: '0.00' });
    expect(await refundOf(caseId)).toMatchObject({ amount: '100.00' });
    expect(await payoutOf(caseId)).toMatchObject({ amount: 30, paidOutAt: null });
  });

  it.each([
    ['credit', () => credit],
    ['a refund', refundTo],
  ] as const)('finishes %s without lowering the debt twice, also when the order was paid in between', async (_label, body) => {
    const { orderId, orderItemId, methodId } = await orderOnCredit();
    const caseId = await received(orderId, orderItemId);
    const corrections = h.container.resolve<{ createCorrection: (...args: unknown[]) => Promise<unknown> }>('correctiveInvoicePort');
    vi.spyOn(corrections, 'createCorrection').mockRejectedValueOnce(new Error('test: the process ended'));
    expect((await settle(caseId, body(methodId))).statusCode).toBe(500);
    expect(await standing(orderId)).toMatchObject({ granted: '1000.00', owed: '200.00' });
    const prefill = (await admin('GET', `/api/v1/admin/returns/${caseId}/settlement`)).json() as { data: { decision?: { moneyState: string } } };
    expect(prefill.data.decision?.moneyState).toBe('moved');

    await markPaid(orderId);
    const refund = vi.spyOn(h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort'), 'refund');
    const res = await settle(caseId, body(methodId));
    expect(res.statusCode, res.body).toBe(200);
    expect(refund).not.toHaveBeenCalled();
    expect(await standing(orderId)).toMatchObject({ granted: '1000.00', owed: '200.00', reason: 'invoice_paid', available: 1000 });
  });

  it('is applied once by two calls at the same moment, and never as both a credit and a refund', async () => {
    const { orderId } = await orderOnCredit();
    const port = h.container.resolve<CreditTopupPort>('creditTopupPort');
    const input = { organizationId: TEST_ORGANIZATION_ID, amount: 100, currency: 'PLN', returnCaseId: crypto.randomUUID(), owedOrderId: orderId };
    const answers = await Promise.all([1, 2, 3].map(() => inScope(() => port.lowerDebtFromReturn(input))));
    expect(answers).toEqual(Array(3).fill({ lowered: '100.00', remainder: '0.00' }));
    expect(await standing(orderId)).toMatchObject({ owed: '200.00' });
    await expect(inScope(() => port.creditFromReturn(input))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await standing(orderId)).toMatchObject({ granted: '1000.00', owed: '200.00' });
  });

  it('ignores a statement about a missing payment: the debt goes first (#3765)', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    const caseId = await received(orderId, orderItemId);
    const res = await settle(caseId, { ...credit, paymentNotRecorded: 'amount_due_lowered' });
    expect(res.statusCode, res.body).toBe(200);
    const row = await inScope(() => h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }));
    expect([row.creditDebtLowered, row.amountDueLowered ?? null, row.paymentStatedReceived]).toEqual(['100.00', null, false]);
  });

  it('touches nothing in another currency', async () => {
    const { orderId } = await orderOnCredit();
    const port = h.container.resolve<CreditTopupPort>('creditTopupPort');
    const answer = await inScope(() =>
      port.lowerDebtFromReturn({ organizationId: TEST_ORGANIZATION_ID, amount: 100, currency: 'EUR', returnCaseId: crypto.randomUUID(), owedOrderId: orderId }),
    );
    expect(answer).toEqual({ lowered: '0.00', remainder: '100.00' });
    expect(await standing(orderId)).toMatchObject({ owed: '300.00' });
  });

  // Issue #3395 — the same for every way of refunding.
  const transfer = refundTo(SEED_PAYMENT_METHOD_ID);
  const owe = (orderId: string, amount: string) =>
    inScope(() => h.em().fork().nativeUpdate(CreditLimitReservation, { orderId }, { amount }));
  const payouts = () => vi.spyOn(h.container.resolve<{ refund: (...args: unknown[]) => Promise<unknown> }>('paymentRefundPort'), 'refund');
  const prefillOf = async (caseId: string) =>
    ((await admin('GET', `/api/v1/admin/returns/${caseId}/settlement`)).json() as { data: SettlementPrefill }).data;
  const detailOf = async (caseId: string) =>
    ((await admin('GET', `/api/v1/admin/returns/${caseId}`)).json() as { data: ReturnCaseDetail }).data;

  it('pays nothing out by transfer for an order nobody paid, returned in two parts', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    const refund = payouts();
    const first = await received(orderId, orderItemId);
    expect((await prefillOf(first)).creditDebt).toEqual({ owed: 300 });
    // No method is needed: nothing is paid out.
    const res = await settle(first, { resolutionType: 'refund', payoutAmount: 0 });
    expect(res.statusCode, res.body).toBe(200);
    expect(await standing(orderId)).toMatchObject({ granted: '1000.00', owed: '200.00', status: 'active' });
    expect((await detailOf(first)).creditDebt).toEqual({ lowered: 100, rest: 0 });
    expect(await refundOf(first)).toMatchObject({ state: 'issued', amount: '100.00' });

    const second = await received(orderId, orderItemId, 2);
    expect((await settle(second, transfer)).statusCode).toBe(200);
    expect(await standing(orderId)).toMatchObject({ owed: '0.00', status: 'released', reason: 'returned' });
    expect(refund).not.toHaveBeenCalled();
    // The method named in vain paid nothing, so nothing says that it did.
    const row = await inScope(() => h.em().fork().findOneOrFail(Refund, { returnCaseId: second }));
    expect(row.paymentMethodId ?? null).toBeNull();

    const buyer = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${second}`, cookies: CUSTOMER_COOKIE });
    expect((buyer.json() as { data: ReturnCaseDetail }).data.creditDebt).toEqual({ lowered: 200, rest: 0 });
  });

  it('pays everything out once the order was marked as paid', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    await markPaid(orderId);
    const refund = payouts();
    const caseId = await received(orderId, orderItemId);
    expect((await prefillOf(caseId)).creditDebt).toBeUndefined();
    expect((await settle(caseId, { resolutionType: 'refund' })).statusCode).toBe(422);
    expect((await settle(caseId, { ...transfer, payoutAmount: 100 })).statusCode).toBe(200);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    expect((await detailOf(caseId)).creditDebt).toBeUndefined();
  });

  it('pays out at most what was paid, and refuses a request for more before anything moves', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    await owe(orderId, '70.00');
    const caseId = await received(orderId, orderItemId);
    const refund = payouts();
    for (const payoutAmount of [100, 30.01, 0]) {
      const refused = await settle(caseId, { ...transfer, payoutAmount });
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json()).toMatchObject({
        error: { code: 'RETURN_PAYOUT_MISMATCH', details: { payable: '30.00', lowered: '70.00', currency: 'PLN' } },
      });
    }
    const noMethod = await settle(caseId, { resolutionType: 'refund', payoutAmount: 30 });
    expect(noMethod.json()).toMatchObject({ error: { details: { code: 'payment_method_required' } } });
    expect(refund).not.toHaveBeenCalled();
    expect(await standing(orderId)).toMatchObject({ owed: '70.00', status: 'active' });

    expect((await settle(caseId, { ...transfer, payoutAmount: 30 })).statusCode).toBe(200);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 30 }));
    expect(await standing(orderId)).toMatchObject({ granted: '1000.00', owed: '0.00' });
    expect((await detailOf(caseId)).creditDebt).toEqual({ lowered: 70, rest: 30 });
  });

  it('finishes an unfinished refund with the same split, also when the order was paid in between', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    await owe(orderId, '70.00');
    const caseId = await received(orderId, orderItemId);
    const refund = payouts().mockRejectedValueOnce(new Error('test: the gateway did not answer'));
    expect((await settle(caseId, transfer)).statusCode).toBe(500);
    expect((await prefillOf(caseId)).decision?.creditDebt).toEqual({ lowered: 70, rest: 30 });
    await markPaid(orderId);
    expect((await prefillOf(caseId)).decision?.creditDebt).toEqual({ lowered: 70, rest: 30 });
    // The amount expected is not judged again: the settlement is the one decided.
    expect((await settle(caseId, { ...transfer, payoutAmount: 100 })).statusCode).toBe(200);
    expect(refund.mock.calls.map(([input]) => (input as { amount: number }).amount)).toEqual([30, 30]);
  });

  const creditPort = () => h.container.resolve<CreditTopupPort>('creditTopupPort');
  /** The refusal of a refund decided as `lowered` 100.00 with nothing to pay out, once the order is paid. */
  const askedAgain = async (caseId: string, orderId: string, res: { statusCode: number; body: string; json: () => unknown }) => {
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({
      error: { code: 'RETURN_PAYOUT_MISMATCH', details: { requested: '0.00', payable: '100.00', lowered: '0.00' } },
    });
    expect(await standing(orderId)).toMatchObject({ granted: '1000.00', owed: '300.00', reason: 'invoice_paid', available: 1000 });
    expect((await prefillOf(caseId)).decision).toBeUndefined();
    expect((await prefillOf(caseId)).creditDebt).toBeUndefined();
    // Asked again: the whole refund is paid out, and by a method.
    expect((await settle(caseId, { resolutionType: 'refund' })).json()).toMatchObject({ error: { details: { code: 'payment_method_required' } } });
    const refund = payouts();
    const settled: ReturnRefundSettledEventV1[] = [];
    const off = h.container.resolve<EventBus>('eventBus').on('return.refund.settled.v1', (e) => void settled.push(e as unknown as ReturnRefundSettledEventV1));
    expect((await settle(caseId, { ...transfer, payoutAmount: 100 })).statusCode).toBe(200);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 100, paymentMethodId: transfer.refundPaymentMethodId }));
    await vi.waitFor(() => expect(settled).toMatchObject([{ amount: 100, paidOutAmount: 100 }]));
    off();
  };

  it('asks again when the order is paid between the decision and the money', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    const caseId = await received(orderId, orderItemId);
    const port = creditPort();
    const lower = port.lowerDebtFromReturn.bind(port);
    vi.spyOn(port, 'lowerDebtFromReturn').mockImplementationOnce(async (input) => {
      await markPaid(orderId);
      return lower(input);
    });
    const refund = payouts();
    const res = await settle(caseId, { resolutionType: 'refund', payoutAmount: 0 });
    expect(refund).not.toHaveBeenCalled();
    await askedAgain(caseId, orderId, res);
  });

  it('asks again when the order is paid before a refund that lowered nothing yet is finished', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    const caseId = await received(orderId, orderItemId);
    vi.spyOn(creditPort(), 'lowerDebtFromReturn').mockRejectedValueOnce(new Error('test: credit limits did not answer'));
    expect((await settle(caseId, { resolutionType: 'refund', payoutAmount: 0 })).statusCode).toBe(500);
    expect((await prefillOf(caseId)).decision).toBeDefined();
    await markPaid(orderId);
    await askedAgain(caseId, orderId, await settle(caseId, { resolutionType: 'refund' }));
  });

  it('finishes a refund that only lowered the debt, without a method, when the order was paid in between', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    const caseId = await received(orderId, orderItemId);
    const corrections = h.container.resolve<{ createCorrection: (...args: unknown[]) => Promise<unknown> }>('correctiveInvoicePort');
    vi.spyOn(corrections, 'createCorrection').mockRejectedValueOnce(new Error('test: the process ended'));
    expect((await settle(caseId, { resolutionType: 'refund', payoutAmount: 0 })).statusCode).toBe(500);
    await markPaid(orderId);
    const refund = payouts();
    expect((await settle(caseId, { resolutionType: 'refund' })).statusCode).toBe(200);
    expect(refund).not.toHaveBeenCalled();
    expect((await detailOf(caseId)).creditDebt).toEqual({ lowered: 100, rest: 0 });
  });

  it('asks again with the new split when a part to pay out was already confirmed', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    await owe(orderId, '70.00');
    const caseId = await received(orderId, orderItemId);
    vi.spyOn(creditPort(), 'lowerDebtFromReturn').mockRejectedValueOnce(new Error('test: credit limits did not answer'));
    expect((await settle(caseId, transfer)).statusCode).toBe(500);
    await owe(orderId, '40.00');
    const refund = payouts();
    expect((await settle(caseId, transfer)).json()).toMatchObject({
      error: { code: 'RETURN_PAYOUT_MISMATCH', details: { requested: '30.00', payable: '60.00', lowered: '40.00' } },
    });
    expect(refund).not.toHaveBeenCalled();
    expect(await standing(orderId)).toMatchObject({ owed: '40.00', status: 'active' });
  });

  it('never records a refund nobody chose a method for as paid out', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    const caseId = await received(orderId, orderItemId);
    const refund = payouts();
    // A replaced port that does not compare what was expected, so no preview knows its answer.
    vi.spyOn(creditPort(), 'lowerDebtFromReturn').mockResolvedValueOnce({ lowered: '0.00', remainder: '100.00' });
    const settled = await admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, { lines: [], resolutionType: 'refund' });
    expect(settled.statusCode, settled.body).toBe(200);
    expect(refund).not.toHaveBeenCalled();
    expect(await refundOf(caseId)).toMatchObject({ state: 'pending_manual', amount: '100.00' });
  });

  it('leaves a refund of nothing for nobody to pay', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    const refund = payouts();
    const caseId = await received(orderId, orderItemId);
    const returnCaseItemId = (await detailOf(caseId)).items[0]!.id;
    const lines = [{ returnCaseItemId, approvedRefundAmount: 0, deductionKind: 'fee', deductionReason: 'Worn' }];
    const res = await settle(caseId, { resolutionType: 'refund', lines });
    expect(res.statusCode, res.body).toBe(200);
    expect(await refundOf(caseId)).toMatchObject({ state: 'issued', amount: '0.00' });
    expect((await detailOf(caseId)).creditDebt).toBeUndefined();
    expect(await standing(orderId)).toMatchObject({ owed: '300.00', status: 'active' });
    expect(refund).not.toHaveBeenCalled();
  });

  it('says that the rest of a credit is still open for an organization without a limit', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    await owe(orderId, '70.00');
    const caseId = await received(orderId, orderItemId);
    const port = creditPort();
    vi.spyOn(port, 'creditFromReturn').mockResolvedValueOnce({ applied: false, lowered: '70.00' });
    expect((await settle(caseId, credit)).statusCode).toBe(200);
    expect((await detailOf(caseId)).creditDebt).toEqual({ lowered: 70, rest: 30, restOutstanding: true });
  });

  const declines = async () => ({ state: 'failed', failureReason: 'declined', nothingMoved: true });

  it('owes the debt again when the rest was certainly not paid out, so the case can be settled another way', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    await owe(orderId, '70.00');
    const caseId = await received(orderId, orderItemId);
    payouts().mockImplementationOnce(declines);
    expect((await settle(caseId, transfer)).statusCode).toBe(502);
    expect(await standing(orderId)).toMatchObject({ owed: '70.00', status: 'active', reason: null });
    const prefill = await prefillOf(caseId);
    expect(prefill.decision).toBeUndefined();
    expect(prefill.creditDebt).toEqual({ owed: 70 });

    expect((await settle(caseId, credit)).statusCode).toBe(200);
    expect(await standing(orderId)).toMatchObject({ granted: '1030.00', owed: '0.00', reason: 'returned' });
    expect((await detailOf(caseId)).creditDebt).toEqual({ lowered: 70, rest: 30 });
  });

  it('owes nothing again for an order paid while the gateway was asked, and then pays everything out', async () => {
    const { orderId, orderItemId } = await orderOnCredit();
    await owe(orderId, '70.00');
    const caseId = await received(orderId, orderItemId);
    const refund = payouts().mockImplementationOnce(async () => {
      await markPaid(orderId);
      return declines();
    });
    expect((await settle(caseId, transfer)).statusCode).toBe(502);
    expect(await standing(orderId)).toMatchObject({ status: 'released', available: 1000 });
    expect((await settle(caseId, transfer)).statusCode).toBe(200);
    expect(refund).toHaveBeenLastCalledWith(expect.objectContaining({ amount: 100 }));
  });

  it('refuses the refund, and leaves the case, while credit limits are off', async () => {
    const { orderId, orderItemId, methodId } = await orderOnCredit();
    const caseId = await received(orderId, orderItemId);
    await withModuleOff('credit_limits', 'deactivated', async () => {
      expect((await prefillOf(caseId)).creditDebt).toEqual({ owed: null });
      expect((await settle(caseId, refundTo(methodId))).statusCode).toBe(503);
      expect((await settle(caseId, transfer)).statusCode).toBe(503);
    });
    expect((await settle(caseId, refundTo(methodId))).statusCode).toBe(200);
    expect(await standing(orderId)).toMatchObject({ owed: '200.00' });
  });
});
