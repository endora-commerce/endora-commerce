import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import type { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { OrderAmountDue, ReturnCaseDetail, ReturnRefundSettledEventV1, SettlementPrefill } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { Order, Payment, Refund } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * Issue #3757 — a return of an order nobody has paid was settled as a refund and
 * paid out. The operator now says whether nothing is paid out and the amount to
 * pay goes down, or the money did arrive.
 */
describe('returns — an order with no recorded payment (#3757)', () => {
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

  const inScope = <T>(work: () => Promise<T>) => withSystemScope('test: an unpaid order', work);
  const admin = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const buyer = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: CUSTOMER_COOKIE, ...(payload ? { payload } : {}) });

  /** An order of 300.00 — three units — that waits for its transfer. */
  const unpaidOrder = async (paymentStatus: 'awaiting_payment' | 'failed' = 'awaiting_payment') => {
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), { paymentStatus });
    return { orderId, orderItemId: itemIds[0]! };
  };
  const attempt = (orderId: string, status: string, amount = '300.00') =>
    inScope(async () => {
      const em = h.em().fork();
      em.create(Payment, { orderId, paymentMethodId: randomUUID(), status, amount, currency: 'PLN' } as never);
      await em.flush();
    });
  async function received(orderId: string, orderItemId: string, quantity = 1): Promise<string> {
    const created = await buyer('POST', '/api/v1/returns', {
      orderId,
      kind: 'return',
      lines: [{ orderItemId, quantity, reasonId: await anyReasonId(h.em()) }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = (created.json() as { data: { id: string } }).data;
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
    return id;
  }
  const settle = (caseId: string, body: object) => admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, { lines: [], ...body });
  const lowered = { resolutionType: 'refund', paymentNotRecorded: 'amount_due_lowered' };
  const arrived = { resolutionType: 'refund', refundPaymentMethodId: SEED_PAYMENT_METHOD_ID, paymentNotRecorded: 'payment_received' };
  const prefillOf = async (id: string) =>
    ((await admin('GET', `/api/v1/admin/returns/${id}/settlement`)).json() as { data: SettlementPrefill }).data;
  const detailOf = async (id: string) => ((await admin('GET', `/api/v1/admin/returns/${id}`)).json() as { data: ReturnCaseDetail }).data;
  const amountDue = async (orderId: string, by = admin) =>
    ((await by('GET', by === admin ? `/api/v1/admin/orders/${orderId}` : `/api/v1/orders/${orderId}`)).json() as { data: { amountDue?: OrderAmountDue } }).data
      .amountDue;
  const rowOf = (caseId: string) => inScope(() => h.em().fork().findOne(Refund, { returnCaseId: caseId }));
  const markPaid = async (orderId: string) => {
    const res = await admin('POST', `/api/v1/admin/orders/${orderId}/payment-status`, { to: 'paid' });
    expect(res.statusCode, res.body).toBe(200);
  };
  const payouts = () => vi.spyOn(h.container.resolve<{ refund: (...args: unknown[]) => Promise<unknown> }>('paymentRefundPort'), 'refund');
  const corrections = () =>
    vi.spyOn(h.container.resolve<{ createCorrection: (...args: unknown[]) => Promise<unknown> }>('correctiveInvoicePort'), 'createCorrection');

  it.each(['awaiting_payment', 'failed'] as const)('refuses a refund or a credit of an order that is %s, until the operator chooses', async (status) => {
    const { orderId, orderItemId } = await unpaidOrder(status);
    const caseId = await received(orderId, orderItemId);
    expect((await prefillOf(caseId)).paymentNotRecorded).toBe(true);
    const refund = payouts();
    for (const [body, code] of [
      [{ resolutionType: 'refund' }, 'refund'],
      [{ resolutionType: 'refund', refundPaymentMethodId: SEED_PAYMENT_METHOD_ID }, 'refund'],
      [{ resolutionType: 'credit' }, 'credit'],
      [{ resolutionType: 'credit', paymentNotRecorded: 'amount_due_lowered' }, 'credit'],
    ] as const) {
      const res = await settle(caseId, body);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'RETURN_PAYMENT_NOT_RECORDED', details: { code } } });
    }
    expect(refund).not.toHaveBeenCalled();
    expect(await rowOf(caseId)).toBeNull();
    expect((await prefillOf(caseId)).decision).toBeUndefined();
  });

  it('pays nothing out and lowers what is left to pay', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    const caseId = await received(orderId, orderItemId);
    const refund = payouts();
    const settled: ReturnRefundSettledEventV1[] = [];
    const off = h.container.resolve<EventBus>('eventBus').on('return.refund.settled.v1', (e) => void settled.push(e as unknown as ReturnRefundSettledEventV1));
    const res = await settle(caseId, lowered);
    expect(res.statusCode, res.body).toBe(200);
    expect(refund).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(settled).toMatchObject([{ amount: 100, paidOutAmount: 0 }]));
    off();

    const row = await rowOf(caseId);
    expect(row).toMatchObject({ settlementState: 'issued', amount: '100.00', amountDueLowered: '100.00', payoutDue: false });
    expect([row!.paymentMethodId ?? null, row!.creditDebtLowered ?? null]).toEqual([null, null]);
    const detail = await detailOf(caseId);
    expect(detail.amountDueLowered).toBe(100);
    expect(detail.refundPayout).toBeUndefined();
    expect(detail.owedAfterPayment).toBeUndefined();
    expect(((await buyer('GET', `/api/v1/returns/${caseId}`)).json() as { data: ReturnCaseDetail }).data.amountDueLowered).toBe(100);
    expect(await amountDue(orderId)).toEqual({ lowered: 100, due: 200 });
    expect(await amountDue(orderId, buyer)).toEqual({ lowered: 100, due: 200 });
    // The order keeps its total and still waits for its payment.
    const order = await inScope(() => h.em().fork().findOneOrFail(Order, { id: orderId }));
    expect([order.total, order.paymentStatus]).toEqual(['300.00', 'awaiting_payment']);
    const audit = await inScope(() => h.em().fork().find(AuditLogEntry, { objectId: caseId }));
    expect(audit.some((entry) => JSON.stringify(entry).includes('"paymentNotRecorded":"amount_due_lowered"'))).toBe(true);

    // Sent again, it is the settlement on record.
    expect((await settle(caseId, lowered)).statusCode).toBeLessThan(500);
    expect(await amountDue(orderId)).toEqual({ lowered: 100, due: 200 });
  });

  it('pays out as before once the operator states that the money did arrive, and leaves the order unpaid', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    const refund = payouts();
    const first = await received(orderId, orderItemId);
    const noMethod = await settle(first, { resolutionType: 'refund', paymentNotRecorded: 'payment_received' });
    expect(noMethod.json()).toMatchObject({ error: { details: { code: 'payment_method_required' } } });
    expect((await settle(first, arrived)).statusCode).toBe(200);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    expect((await rowOf(first))!.amountDueLowered ?? null).toBeNull();
    expect((await detailOf(first)).amountDueLowered).toBeUndefined();
    expect(await amountDue(orderId)).toBeUndefined();
    const order = await inScope(() => h.em().fork().findOneOrFail(Order, { id: orderId }));
    expect(order.paymentStatus).toBe('awaiting_payment');
  });

  it('refuses damages, which are deducted from money that is paid out, and takes a fee', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    const caseId = await received(orderId, orderItemId);
    const returnCaseItemId = (await detailOf(caseId)).items[0]!.id;
    const withheld = (deductionKind: string) => ({
      ...lowered,
      lines: [{ returnCaseItemId, approvedRefundAmount: 80, deductionKind, deductionReason: 'Scratched' }],
    });
    const res = await settle(caseId, withheld('damages'));
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ error: { code: 'RETURN_DAMAGES_WITHOUT_PAYOUT' } });
    const fee = await settle(caseId, withheld('fee'));
    expect(fee.statusCode, fee.body).toBe(200);
    expect(await amountDue(orderId)).toEqual({ lowered: 80, due: 220 });
  });

  it('refuses to pay nothing out of an order paid meanwhile, before the request and while it is settled', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    expect((await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' })).statusCode).toBe(201);
    const caseId = await received(orderId, orderItemId);
    const real = h.container.resolve<{ createCorrection: (...args: unknown[]) => Promise<unknown> }>('correctiveInvoicePort').createCorrection;
    const port = h.container.resolve<object>('correctiveInvoicePort');
    corrections().mockImplementationOnce(async (...args) => {
      await markPaid(orderId);
      return real.apply(port, args);
    });
    const refund = payouts();
    const during = await settle(caseId, lowered);
    expect(during.statusCode, during.body).toBe(409);
    expect(during.json()).toMatchObject({ error: { code: 'RETURN_PAYMENT_RECORDED' } });
    expect(await rowOf(caseId)).toBeNull();
    const prefill = await prefillOf(caseId);
    expect([prefill.decision, prefill.paymentNotRecorded]).toEqual([undefined, undefined]);

    expect((await settle(caseId, lowered)).json()).toMatchObject({ error: { code: 'RETURN_PAYMENT_RECORDED' } });
    expect(refund).not.toHaveBeenCalled();
    const { paymentNotRecorded: _, ...asPaid } = arrived;
    const again = await settle(caseId, asPaid);
    expect(again.statusCode, again.body).toBe(200);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    expect(await amountDue(orderId)).toBeUndefined();
  });

  it('finishes an interrupted settlement as it was decided', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    expect((await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' })).statusCode).toBe(201);
    const caseId = await received(orderId, orderItemId);
    corrections().mockRejectedValueOnce(new Error('test: the process ended'));
    expect((await settle(caseId, lowered)).statusCode).toBe(500);
    expect((await prefillOf(caseId)).decision).toMatchObject({ lowersAmountDue: true });
    const refund = payouts();
    // A repeat need not say the choice again.
    const res = await settle(caseId, { resolutionType: 'refund' });
    expect(res.statusCode, res.body).toBe(200);
    expect(refund).not.toHaveBeenCalled();
    expect(await rowOf(caseId)).toMatchObject({ amountDueLowered: '100.00' });
  });

  it('settles an interrupted one anew when the operator chooses otherwise: no money has moved', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    expect((await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' })).statusCode).toBe(201);
    const caseId = await received(orderId, orderItemId);
    corrections().mockRejectedValueOnce(new Error('test: the process ended'));
    expect((await settle(caseId, lowered)).statusCode).toBe(500);
    const refund = payouts();
    const res = await settle(caseId, arrived);
    expect(res.statusCode, res.body).toBe(200);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    expect((await rowOf(caseId))!.amountDueLowered ?? null).toBeNull();
    expect(await amountDue(orderId)).toBeUndefined();
    const audit = await inScope(() => h.em().fork().find(AuditLogEntry, { objectId: caseId }));
    expect(audit.some((entry) => JSON.stringify(entry).includes('"cause":"settled_anew"'))).toBe(true);
  });

  it('pays it out once the order was paid meanwhile, without asking for the choice', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    expect((await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' })).statusCode).toBe(201);
    const caseId = await received(orderId, orderItemId);
    corrections().mockRejectedValueOnce(new Error('test: the process ended'));
    expect((await settle(caseId, lowered)).statusCode).toBe(500);
    await markPaid(orderId);
    const { paymentNotRecorded: _, ...asPaid } = arrived;
    expect((await settle(caseId, asPaid)).statusCode).toBe(200);
    expect(await amountDue(orderId)).toBeUndefined();
  });

  /** Runs `work` around the last look at the payment, inside the transaction that finishes the case. */
  const atLastLook = (work: (look: () => Promise<boolean | null>) => Promise<boolean | null>) => {
    const port = h.container.resolve<{ lockPaymentRecorded: (...args: unknown[]) => Promise<boolean | null> }>('orderPaymentStatusLockPort');
    const real = port.lockPaymentRecorded.bind(port);
    vi.spyOn(port, 'lockPaymentRecorded').mockImplementationOnce((...args) => work(() => real(...args)));
  };

  it('settles nothing when the payment is recorded just before the case is finished', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    const caseId = await received(orderId, orderItemId);
    atLastLook(async (look) => {
      await markPaid(orderId);
      return look();
    });
    const res = await settle(caseId, lowered);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'RETURN_PAYMENT_RECORDED' } });
    expect(await rowOf(caseId)).toBeNull();
    expect((await prefillOf(caseId)).decision).toBeUndefined();
    expect((await detailOf(caseId)).statusCode).toBe('received');
  });

  it('makes a payment recorded after that look wait until the case is finished', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    const caseId = await received(orderId, orderItemId);
    let paid: Promise<unknown> = Promise.resolve();
    let paidFirst = false;
    atLastLook(async (look) => {
      const answer = await look();
      paid = markPaid(orderId).then(() => {
        paidFirst = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(paidFirst).toBe(false);
      return answer;
    });
    expect((await settle(caseId, lowered)).statusCode).toBe(200);
    await paid;
    expect(await amountDue(orderId)).toEqual({ lowered: 100, due: 200 });
  });

  it('takes a transfer of the lowered amount, and holds no more as received', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    expect((await settle(await received(orderId, orderItemId), lowered)).statusCode).toBe(200);
    await attempt(orderId, 'awaiting_payment');
    const payment = await inScope(() => h.em().fork().findOneOrFail(Payment, { orderId }));
    const report = (amount: number) =>
      h.container
        .resolve<{ receive: (input: object) => Promise<{ status: string; settlementMismatch?: unknown }> }>('receivePaymentPort')
        .receive({ paymentId: payment.id, outcome: 'success', amount, currency: 'PLN' });
    expect((await report(250)).settlementMismatch).toMatchObject({ expectedAmount: '200.00' });
    expect(await report(200)).toMatchObject({ status: 'paid' });
    expect(await amountDue(orderId)).toEqual({ lowered: 100, due: 200 });
    const figures = await admin('GET', `/api/v1/admin/orders/${orderId}/refund-mark`);
    expect(figures.json()).toMatchObject({ data: { received: '200.00', refunded: '0.00', markAdds: '200.00' } });
  });

  it('states paid on a VAT invoice issued afterwards what the customer transferred', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    expect((await settle(await received(orderId, orderItemId), lowered)).statusCode).toBe(200);
    await markPaid(orderId);
    const issued = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(issued.statusCode, issued.body).toBe(201);
    expect((issued.json() as { data: { paidTotal: number } }).data).toMatchObject({ paidTotal: 200 });
  });

  it('pays a later return out once the order is paid, and leaves the earlier one', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    expect((await settle(await received(orderId, orderItemId), lowered)).statusCode).toBe(200);
    await markPaid(orderId);
    const refund = payouts();
    const { paymentNotRecorded: _, ...asPaid } = arrived;
    expect((await settle(await received(orderId, orderItemId), asPaid)).statusCode).toBe(200);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    expect(await amountDue(orderId)).toEqual({ lowered: 100, due: 200 });
  });

  it('says what is owed to a customer whose open payment still took the full total', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    const caseId = await received(orderId, orderItemId);
    expect((await settle(caseId, lowered)).statusCode).toBe(200);
    // An operator's mark says nothing of how much arrived.
    await markPaid(orderId);
    expect((await amountDue(orderId))?.overpaid).toBeUndefined();
    await attempt(orderId, 'paid');
    expect(await amountDue(orderId)).toEqual({ lowered: 100, due: 200, overpaid: { paid: 300, owed: 100 } });
    expect((await detailOf(caseId)).owedAfterPayment).toEqual({ paid: 300, owed: 100 });
    // The buyer's replies leave the shop's task out.
    expect(await amountDue(orderId, buyer)).toEqual({ lowered: 100, due: 200 });
    expect(((await buyer('GET', `/api/v1/returns/${caseId}`)).json() as { data: ReturnCaseDetail }).data.owedAfterPayment).toBeUndefined();
  });

  it('refuses a new payment, which would take the full total', async () => {
    const { orderId, orderItemId } = await unpaidOrder('failed');
    await attempt(orderId, 'failed');
    expect((await settle(await received(orderId, orderItemId), lowered)).statusCode).toBe(200);
    // A completed order takes no new payment anyway; one still on its way does.
    await inScope(() => h.em().fork().nativeUpdate(Order, { id: orderId }, { status: 'shipped' }));
    for (const res of [
      await buyer('POST', `/api/v1/orders/${orderId}/payments/retry`),
      await admin('POST', `/api/v1/admin/orders/${orderId}/payments/retry`),
    ]) {
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'PAYMENT_AMOUNT_LOWERED' } });
    }
  });

  it('leaves nothing to pay for an order returned whole, and the full total while returns is off', async () => {
    const { orderId, orderItemId } = await unpaidOrder();
    expect((await settle(await received(orderId, orderItemId, 3), lowered)).statusCode).toBe(200);
    expect(await amountDue(orderId)).toEqual({ lowered: 300, due: 0 });
    await withModuleOff('returns', 'deactivated', async () => {
      expect(await amountDue(orderId)).toBeUndefined();
    });
  });
});
