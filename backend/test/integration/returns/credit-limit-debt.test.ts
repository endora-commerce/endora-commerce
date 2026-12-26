import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { CreditTopupPort } from '@endora-commerce/contracts';
import type { CreditLimitService } from '../../../../packages/modules/credit_limits/src/backend/services/credit-limit-service.js';
import { CreditLimit, CreditLimitReservation, Order, Refund } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';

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

  /** An invoiced order of 300.00 — three units — bought on the limit; the reservation holds all of it. */
  async function orderOnCredit(): Promise<{ orderId: string; orderItemId: string; methodId: string }> {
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
    const invoice = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(invoice.statusCode, invoice.body).toBe(201);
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

  const settle = (caseId: string, body: object) => admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, { lines: [], ...body });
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

  it('touches nothing in another currency', async () => {
    const { orderId } = await orderOnCredit();
    const port = h.container.resolve<CreditTopupPort>('creditTopupPort');
    const answer = await inScope(() =>
      port.lowerDebtFromReturn({ organizationId: TEST_ORGANIZATION_ID, amount: 100, currency: 'EUR', returnCaseId: crypto.randomUUID(), owedOrderId: orderId }),
    );
    expect(answer).toEqual({ lowered: '0.00', remainder: '100.00' });
    expect(await standing(orderId)).toMatchObject({ owed: '300.00' });
  });

  it('refuses the refund, and leaves the case, while credit limits are off', async () => {
    const { orderId, orderItemId, methodId } = await orderOnCredit();
    const caseId = await received(orderId, orderItemId);
    await withModuleOff('credit_limits', 'deactivated', async () => {
      expect((await settle(caseId, refundTo(methodId))).statusCode).toBe(503);
    });
    expect((await settle(caseId, refundTo(methodId))).statusCode).toBe(200);
    expect(await standing(orderId)).toMatchObject({ owed: '200.00' });
  });
});
