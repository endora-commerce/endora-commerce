import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import type { PaymentReferencePort, ReceivePaymentPort, RefundAnomaly } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedCartForStubCustomer, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { AdminNotification, Payment } from '../../helpers/package-entities.js';

const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

/**
 * Issue #4036 — a refund that was reported and could not simply be booked is shown to the staff with
 * the order's payments, whoever wrote it, until one of them marks it as checked.
 */
describe('a reported refund to check', () => {
  let h: BackendServerHandle;
  let orderId: string;
  let paymentId: string;
  const receive = (): ReceivePaymentPort => h.container.resolve<ReceivePaymentPort>('receivePaymentPort');
  const references = (): PaymentReferencePort => h.container.resolve<PaymentReferencePort>('paymentReferencePort');

  const shown = async (): Promise<RefundAnomaly[]> => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}/payments`, ...ADMIN });
    expect(res.statusCode).toBe(200);
    return (res.json() as { data: Array<{ refundAnomalies: RefundAnomaly[] }> }).data[0]!.refundAnomalies;
  };
  const check = (id: string, order = orderId) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${order}/payments/${paymentId}/refund-anomalies/${id}/check`, ...ADMIN });
  const bell = () => h.em().fork().find(AdminNotification, { kind: 'payments.refund_anomaly' });
  const payment = () => h.em().fork().findOneOrFail(Payment, { id: paymentId });

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedCartForStubCustomer(h.em());
    const place = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: {
        deliveryAddressId: '00000000-0000-4000-8000-0000000000d1',
        billingAddressId: '00000000-0000-4000-8000-0000000000d2',
        deliveryMethodId: '00000000-0000-4000-8000-0000000000e1',
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
      cookies: { b2b_session: 'stub-customer-session' },
    });
    expect(place.statusCode).toBe(201);
    orderId = (place.json() as { data: { id: string } }).data.id;
    paymentId = (await h.em().fork().findOneOrFail(Payment, { orderId })).id;
  });
  afterAll(async () => teardownBackendServer(h));

  beforeEach(async () => {
    const em = h.em().fork();
    await em.nativeUpdate(Payment, { id: paymentId }, { status: 'paid', refundedAmount: '0.00', providerDetails: null });
    await em.nativeDelete(AdminNotification, { kind: 'payments.refund_anomaly' });
  });

  it('shows the one the platform found and the one a module wrote, and a bell entry for each', async () => {
    await receive().reflectRefund({ paymentId, refundedAmount: 1.005, currency: 'PLN', fullyRefunded: false, externalRefundId: 're_1' });
    await references().mergeProviderDetails(paymentId, { refundAnomaly: { reason: 'acme_chargeback', externalRefundId: 're_2' } });

    expect(await shown()).toMatchObject([
      { reason: 'amount_precision_exceeded', reportedRefundedAmount: '1.005', currency: 'PLN', externalRefundId: 're_1', checkedAt: null },
      { reason: 'acme_chargeback', reportedRefundedAmount: null, externalRefundId: 're_2', checkedAt: null },
    ]);
    const entries = await bell();
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ audience: 'all_admins', subjectId: paymentId, linkPath: `/orders/${orderId}?tab=payment` });

    // The provider repeats itself: nothing new to show, and nobody is called again.
    await receive().reflectRefund({ paymentId, refundedAmount: 1.005, currency: 'PLN', fullyRefunded: false, externalRefundId: 're_1' });
    expect(await shown()).toHaveLength(2);
    expect(await bell()).toHaveLength(2);
  });

  it('keeps it through a later settlement and a later refund', async () => {
    await h.em().fork().nativeUpdate(Payment, { id: paymentId }, { status: 'awaiting_payment' });
    await references().mergeProviderDetails(paymentId, { refundAnomaly: { reason: 'refund_amount_missing' } });
    await receive().receive({ paymentId, outcome: 'success', providerDetails: { session: 's1' } });
    expect((await payment()).providerDetails).toMatchObject({ session: 's1', refundAnomaly: { reason: 'refund_amount_missing' } });
    await receive().reflectRefund({ paymentId, refundedAmount: 1, currency: 'PLN', fullyRefunded: false, providerDetails: { refund: 'r1' } });
    expect(await shown()).toMatchObject([{ reason: 'refund_amount_missing' }]);
  });

  it('marks one as checked, with an audit entry, and changes nothing else', async () => {
    await references().mergeProviderDetails(paymentId, {
      refundAnomaly: { reason: 'acme_chargeback', reportedRefundedAmount: '77.77', currency: 'PLN' },
    });
    const before = await payment();
    const [anomaly] = await shown();

    const res = await check(anomaly!.id);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { refundAnomalies: RefundAnomaly[] } }).data.refundAnomalies).toMatchObject([
      { id: anomaly!.id, reason: 'acme_chargeback', checkedAt: expect.any(String) },
    ]);
    const after = await payment();
    expect([after.status, after.refundedAmount, after.amount]).toEqual([before.status, before.refundedAmount, before.amount]);

    const entries = () => h.em().fork().find(AuditLogEntry, { objectType: 'payment', objectId: paymentId, action: 'payment.check_refund_anomaly' });
    expect(await entries()).toMatchObject([
      {
        stateBefore: { refundAnomalyId: anomaly!.id, reason: 'other', checked: false },
        stateAfter: { refundAnomalyId: anomaly!.id, reason: 'other', checked: true },
      },
    ]);
    // Neither the amount nor the module's own reason, which is free text.
    expect(JSON.stringify(await entries())).not.toMatch(/77\.77|acme/);

    // A second press, and the report repeated by the provider, change nothing.
    const first = (await shown())[0]!.checkedAt;
    expect((await check(anomaly!.id)).statusCode).toBe(200);
    await references().mergeProviderDetails(paymentId, {
      refundAnomaly: { reason: 'acme_chargeback', reportedRefundedAmount: '77.77', currency: 'PLN' },
    });
    expect(await shown()).toMatchObject([{ checkedAt: first }]);
    expect(await entries()).toHaveLength(1);
  });

  it('loses nothing when a check, reports, a refund and a settlement come at once', async () => {
    await h.em().fork().nativeUpdate(Payment, { id: paymentId }, { status: 'awaiting_payment' });
    await references().mergeProviderDetails(paymentId, { refundAnomaly: { reason: 'refund_amount_missing' } });
    const [anomaly] = await shown();
    const { amount } = await payment();
    await Promise.all([
      check(anomaly!.id),
      receive().receive({ paymentId, outcome: 'success', providerDetails: { session: 's2' } }),
      receive().reflectRefund({ paymentId, refundedAmount: Number(amount), currency: 'PLN', fullyRefunded: true }),
      ...[1, 2, 3].map((n) =>
        references().mergeProviderDetails(paymentId, { refundAnomaly: { reason: 'refund_failed_after_issue', externalRefundId: `re_${n}` } }),
      ),
    ]);
    const all = await shown();
    expect(all.map((entry) => entry.externalRefundId).sort()).toEqual([null, 're_1', 're_2', 're_3'].sort());
    expect(all.find((entry) => entry.id === anomaly!.id)!.checkedAt).not.toBeNull();
    expect(await bell()).toHaveLength(4);
  });

  it('takes the bell entries away with the last open report, and not before', async () => {
    for (const n of [1, 2]) await references().mergeProviderDetails(paymentId, { refundAnomaly: { reason: 'refund_amount_missing', externalRefundId: `re_${n}` } });
    const [first, second] = await shown();
    await check(first!.id);
    expect(await bell()).toHaveLength(2);
    await check(second!.id);
    expect(await bell()).toEqual([]);
  });

  it('keeps one that comes with a settlement that is not applied', async () => {
    const report = (n: number) => ({ refundAnomaly: { reason: 'refund_failed_after_issue', externalRefundId: `re_${n}` }, session: 'not-kept' });
    // Paid already.
    expect(await receive().receive({ paymentId, outcome: 'success', providerDetails: report(1) })).toMatchObject({ idempotent: true });
    // The amount differs, told twice.
    await h.em().fork().nativeUpdate(Payment, { id: paymentId }, { status: 'awaiting_payment' });
    for (const n of [2, 3]) {
      const answer = await receive().receive({ paymentId, outcome: 'success', amount: 1.11, currency: 'PLN', providerDetails: report(n) });
      expect(answer).toMatchObject({ status: 'awaiting_payment', idempotent: n === 3, settlementMismatch: { notifiedAmount: '1.11' } });
    }
    expect((await shown()).map((entry) => entry.externalRefundId)).toEqual(['re_1', 're_2', 're_3']);
    expect(await bell()).toHaveLength(3);
    expect((await payment()).providerDetails).not.toHaveProperty('session');
  });

  it('keeps one that comes with a decline that changes nothing: after a refund, and on a closed attempt', async () => {
    const decline = (ref: string) =>
      receive().receive({ paymentId, outcome: 'failure', providerDetails: { refundAnomaly: { reason: 'refund_failed_after_issue', externalRefundId: ref } } });
    await h.em().fork().nativeUpdate(Payment, { id: paymentId }, { status: 'refunded' });
    expect(await decline('re_1')).toMatchObject({ status: 'refunded', idempotent: true });
    await h.em().fork().nativeUpdate(Payment, { id: paymentId }, { status: 'failed', closedAt: new Date() });
    expect(await decline('re_2')).toMatchObject({ status: 'failed', idempotent: true });
    await h.em().fork().nativeUpdate(Payment, { id: paymentId }, { closedAt: null });
    expect((await shown()).map((entry) => entry.externalRefundId)).toEqual(['re_1', 're_2']);
    expect(await bell()).toHaveLength(2);
  });

  it('refuses a report the payment does not keep, and a payment of another order', async () => {
    expect((await check('nope')).statusCode).toBe(404);
    await references().mergeProviderDetails(paymentId, { refundAnomaly: { reason: 'refund_amount_missing' } });
    const [anomaly] = await shown();
    const other = await check(anomaly!.id, '00000000-0000-4000-8000-00000000dead');
    expect(other.statusCode).toBe(404);
    expect((other.json() as { error: { code: string } }).error.code).toBe('ORDER_NOT_FOUND');
    expect(await shown()).toMatchObject([{ checkedAt: null }]);
  });

  it('books a refund above what was paid as reported, and asks the staff to check it', async () => {
    const { amount } = await payment();
    const reported = Number(amount) + 5;
    await receive().reflectRefund({ paymentId, refundedAmount: reported, currency: 'PLN', fullyRefunded: true, externalRefundId: 're_9' });
    const booked = await payment();
    expect([booked.status, Number(booked.refundedAmount)]).toEqual(['refunded', reported]);
    expect(await shown()).toMatchObject([
      { reason: 'refunded_more_than_paid', reportedRefundedAmount: booked.refundedAmount, externalRefundId: 're_9' },
    ]);
  });
});
