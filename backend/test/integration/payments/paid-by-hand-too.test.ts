import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OrderSecondPayment, PaymentAdapter, PaymentAdapterRegistryPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_ADDRESS_BILLING_ID, SEED_ADDRESS_DELIVERY_ID, SEED_DELIVERY_METHOD_ID } from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { Payment, PaymentMethod, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setSellerSettings } from '../invoices/helpers.js';

/**
 * Issue #3952 — the mark by hand holds no sum, so the platform says that both happened and calls nothing
 * owed. What the operator answers is kept: the day the money went back another way, or, after the
 * gateway refunded its payment in full, that the customer's other payment is still here.
 */
const BUYER = { cookies: { b2b_session: 'stub-customer-session' } };
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

interface AttemptRow {
  id: string;
  status: string;
}

describe('an order marked as paid by hand and then paid through the gateway', () => {
  let h: BackendServerHandle;
  const adapterKey = `gw_${randomUUID().slice(0, 8)}`;
  let methodId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    await em.execute(`update "stock_levels" set "on_hand" = 1000 where "product_id" = ?`, [SEED_PRODUCT_101_ID]);
    const adapter: PaymentAdapter = {
      adapterKey,
      type: 'gateway',
      validateUseOnStorefront: async () => true,
      validateUseOnAdmin: async () => true,
      validateUseInApi: async () => true,
      onStorefrontOrderCreated: async () => ({ kind: 'redirect', url: `https://psp.example/pay/${randomUUID()}` }),
      onReceivePayment: async () => ({ result: 'success' }),
    };
    h.container.resolve<PaymentAdapterRegistryPort>('paymentAdapterRegistry').register(adapter, 'payments');
    const method = em.create(PaymentMethod, {
      code: adapterKey,
      name: { default: 'Gateway' },
      kind: 'gateway',
      adapter: adapterKey,
      status: 'active',
      statusOnPending: 'new',
      statusOnSuccess: 'paid',
      statusOnFailure: 'on_hold',
    });
    await em.persist(method).flush();
    methodId = method.id;
    await setSellerSettings(h);
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function place(): Promise<string> {
    const add = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 }, ...BUYER });
    expect(add.statusCode, add.body).toBe(200);
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: methodId,
      },
      ...BUYER,
    });
    expect(placed.statusCode, placed.body).toBe(201);
    return (placed.json() as { data: { id: string } }).data.id;
  }
  const list = async (orderId: string) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}/payments`, ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { data: AttemptRow[]; order: { paymentStatus: string } };
  };
  const report = async (paymentId: string, outcome: 'success' | 'failure' = 'success') => {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/payments/receive', payload: { paymentId, adapter: adapterKey, outcome }, ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
  };
  const bells = (orderId: string) =>
    h.em().execute<{ title: string; required_permission: string; link_path: string }[]>(
      `select "title", "required_permission", "link_path" from "admin_notifications" where "kind" = 'payments.second_payment' and "subject_id" = ?`,
      [orderId],
    );
  const orderStatus = async (orderId: string) =>
    (await h.em().execute<{ status: string }[]>(`select "status" from "orders" where "id" = ?`, [orderId]))[0]!.status;

  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => {
    const res = await h.app.inject({ method, url: `/api/v1/admin/orders/${url}`, ...(payload ? { payload } : {}), ...ADMIN });
    return { status: res.statusCode, body: res.json() as { data: Record<string, unknown>; error?: { details?: { code?: string } } } };
  };
  const byHandOf = async (orderId: string) => ((await call('GET', orderId)).body.data.secondPayment as OrderSecondPayment | undefined)?.byHand;
  const onTab = async (orderId: string) => ((await list(orderId)) as { paidByHandToo?: object }).paidByHandToo;
  const refund = (paymentId: string, refundedAmount: number, fullyRefunded = true) =>
    h.container
      .resolve<{ reflectRefund(input: object): Promise<unknown> }>('receivePaymentHandler')
      .reflectRefund({ paymentId, refundedAmount, currency: 'PLN', fullyRefunded });
  const entries = async (orderId: string, action: string): Promise<number> =>
    (await h.em().execute<{ n: number }[]>(`select count(*)::int as n from "audit_log_entries" where "object_id" = ? and "action" = ?`, [orderId, action]))[0]!.n;
  const mark = async (orderId: string, to: 'paid' | 'refunded') => {
    const res = await call('POST', `${orderId}/payment-status`, { to });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const move = async (orderId: string, to: string) => {
    const res = await call('POST', `${orderId}/status`, { to });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const invoice = async (orderId: string): Promise<{ paidTotal: number; amountDue: number; grossTotal: number }> => {
    const res = await call('POST', `${orderId}/invoices`, { kind: 'invoice' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as never;
  };

  /** The names and payloads of what was announced about an order while `act` ran. */
  const announced = async (orderId: string, act: () => Promise<unknown>): Promise<{ name: string; from?: string; to?: string }[]> => {
    const emit = vi.spyOn(h.eventBus, 'emit');
    await act();
    const calls = emit.mock.calls as unknown as [string, { orderId?: string; from?: string; to?: string } | undefined][];
    emit.mockRestore();
    return calls.flatMap(([name, event]) => (event?.orderId === orderId ? [{ name, ...(event.from ? { from: event.from } : {}), ...(event.to ? { to: event.to } : {}) }] : []));
  };

  /** Marked as paid by hand, then paid through the gateway. */
  const both = async (): Promise<{ orderId: string; paymentId: string; total: number }> => {
    const orderId = await place();
    const paymentId = (await list(orderId)).data[0]!.id;
    await mark(orderId, 'paid');
    await report(paymentId);
    return { orderId, paymentId, total: Number((await h.em().fork().findOneOrFail(Payment, { id: paymentId })).amount) };
  };

  it('says it once, also when the gateway reports twice, and calls nothing owed', async () => {
    const { orderId, paymentId, total } = await both();
    await report(paymentId);
    const said = (await call('GET', orderId)).body.data.secondPayment;
    expect(said).toEqual({ paid: total, due: total, byHand: { paid: total, state: 'open' } });
    expect(await onTab(orderId)).toEqual({ paid: total, state: 'open' });
    expect(await bells(orderId)).toHaveLength(1);

    await refund(paymentId, 1, false);
    expect(await byHandOf(orderId)).toEqual({ paid: total, state: 'open' });
  });

  it('says nothing of an order that was only marked, or only paid', async () => {
    const marked = await place();
    await mark(marked, 'paid');
    const paid = await place();
    await report((await list(paid)).data[0]!.id);
    await mark(paid, 'paid');
    for (const orderId of [marked, paid]) expect((await call('GET', orderId)).body.data.secondPayment).toBeUndefined();
  });

  it('keeps saying it when the order is cancelled afterwards, and hides it while the order is marked refunded', async () => {
    const { orderId } = await both();
    await move(orderId, 'on_hold');
    await move(orderId, 'cancelled');
    expect(await byHandOf(orderId)).toMatchObject({ state: 'open' });
    await mark(orderId, 'refunded');
    expect(await byHandOf(orderId)).toBeUndefined();
    expect((await call('DELETE', `${orderId}/refund-mark`)).status).toBe(200);
    expect(await byHandOf(orderId)).toMatchObject({ state: 'open' });
  });

  it('records the day it was given back another way, once, without a sum, and says it again when that is withdrawn', async () => {
    const { orderId, total } = await both();
    const url = `${orderId}/extra-payment-returns`;
    expect((await call('POST', url, { returnedOn: '2099-01-01' })).body.error?.details?.code).toBe('future_date');
    expect((await call('POST', url, { returnedOn: '2026-12-01', amount: 5 })).status).toBe(400);

    const answers = await Promise.all([call('POST', url, { returnedOn: '2026-12-01' }), call('POST', url, { returnedOn: '2026-12-01' })]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(answers.find((a) => a.status === 409)!.body.error?.details?.code).toBe('no_extra_payment');
    expect(await entries(orderId, 'order.extra_payment_return.record')).toBe(1);

    const said = (await byHandOf(orderId))!;
    expect(said).toEqual({ paid: total, state: 'returned', returns: [{ id: expect.any(String) as string, returnedOn: '2026-12-01' }] });
    // No sum is involved: the order reads as paid in full, and its invoice does.
    expect((await call('GET', `${orderId}/refund-mark`)).body.data).toMatchObject({ received: total.toFixed(2), refunded: '0.00' });
    expect(await invoice(orderId)).toMatchObject({ amountDue: 0 });

    const row = said.returns![0]!.id;
    expect((await call('DELETE', `${url}/${row}`)).status).toBe(200);
    expect((await call('DELETE', `${url}/${row}`)).status).toBe(200);
    expect(await entries(orderId, 'order.extra_payment_return.withdraw')).toBe(1);
    expect(await byHandOf(orderId)).toEqual({ paid: total, state: 'open' });
  });

  it('finds no record of another order, and none where there is no such payment', async () => {
    const plain = await place();
    expect((await call('POST', `${plain}/extra-payment-returns`, { returnedOn: '2026-12-01' })).body.error?.details?.code).toBe('no_extra_payment');
    expect((await call('DELETE', `${plain}/extra-payment-returns/${randomUUID()}`)).status).toBe(404);
  });

  it('leaves the order refunded and on hold after a full refund, and says why; its invoice follows the answer', async () => {
    const { orderId, paymentId, total } = await both();
    await refund(paymentId, total);
    expect((await list(orderId)).order.paymentStatus).toBe('refunded');
    expect(await orderStatus(orderId)).toBe('on_hold');
    expect(await byHandOf(orderId)).toEqual({ paid: total, state: 'refunded' });
    expect((await call('GET', `${orderId}/refund-mark`)).body.data).toMatchObject({ withdrawable: true, otherPaymentByHand: true });
    const unanswered = await call('POST', `${orderId}/invoices`, { kind: 'invoice' });
    expect([unanswered.status, (unanswered.body.error as { code?: string }).code]).toEqual([422, 'INVOICE_ORDER_REFUNDED']);

    const events = await announced(orderId, async () => {
      const answers = await Promise.all([1, 2].map(() => call('DELETE', `${orderId}/refund-mark`)));
      expect(answers.map((a) => a.status)).toEqual([200, 200]);
    });
    // Nothing else is announced, so nothing that an e-mail, an invoice or a shipment follows.
    expect(events).toEqual([{ name: 'order.payment_status_changed.v1', from: 'refunded', to: 'paid' }]);
    expect(await entries(orderId, 'order.refund_mark_withdraw')).toBe(1);
    expect((await list(orderId)).order.paymentStatus).toBe('paid');
    expect(await orderStatus(orderId)).toBe('on_hold');
    expect(await byHandOf(orderId)).toBeUndefined();
    expect((await call('GET', `${orderId}/refund-mark`)).body.data).toMatchObject({ received: total.toFixed(2), refunded: '0.00' });
    const issued = await invoice(orderId);
    expect(issued).toMatchObject({ paidTotal: issued.grossTotal, amountDue: 0 });

    // The other payment goes back too.
    await mark(orderId, 'refunded');
    expect((await list(orderId)).order.paymentStatus).toBe('refunded');
  });

  it('keeps refusing it for any other payment the gateway refunded in full', async () => {
    const orderId = await place();
    const paymentId = (await list(orderId)).data[0]!.id;
    await report(paymentId);
    await refund(paymentId, Number((await h.em().fork().findOneOrFail(Payment, { id: paymentId })).amount));
    const res = await call('DELETE', `${orderId}/refund-mark`);
    expect([res.status, res.body.error?.details?.code]).toEqual([409, 'payment_refund_recorded']);
    expect(await byHandOf(orderId)).toBeUndefined();
  });

  it('says it beside what a further payment of the gateway brought, which has its sums', async () => {
    const { orderId, paymentId, total } = await both();
    const em = h.em().fork();
    await em.persist(em.create(Payment, { orderId, paymentMethodId: methodId, status: 'paid', amount: total.toFixed(2), currency: 'PLN', attemptNo: 2, paidAt: new Date() })).flush();
    expect((await call('GET', orderId)).body.data.secondPayment).toEqual({ paid: 2 * total, due: total, owed: total, byHand: { paid: total, state: 'open' } });
    await refund(paymentId, total);
    // The further payment still holds its money, so the order stays paid and there is nothing left to say.
    expect((await list(orderId)).order.paymentStatus).toBe('paid');
    expect((await call('GET', orderId)).body.data.secondPayment).toBeUndefined();
  });

  it('leaves a refund that a return case made alone: the goods came back', async () => {
    const { orderId, paymentId, total } = await both();
    const em = h.em().fork();
    const [order] = await em.execute<{ sales_channel_id: string; placed_by_customer_account_id: string; organization_id: string }[]>(
      `select "sales_channel_id", "placed_by_customer_account_id", "organization_id" from "orders" where "id" = ?`,
      [orderId],
    );
    await withSystemScope('test: a settled return', async () => {
      const rc = em.create(ReturnCase, {
        kind: 'return',
        orderId,
        salesChannelId: order!.sales_channel_id,
        customerAccountId: order!.placed_by_customer_account_id,
        organizationId: order!.organization_id,
        statusCode: 'resolved',
        currency: 'PLN',
        submittedAt: new Date(),
      } as never);
      em.create(Refund, { returnCaseId: (rc as { id: string }).id, resolutionType: 'refund', amount: total.toFixed(2), currency: 'PLN', settlementState: 'issued' } as never);
      await em.flush();
    });
    await refund(paymentId, total);

    expect((await list(orderId)).order.paymentStatus).toBe('refunded');
    expect(await byHandOf(orderId)).toBeUndefined();
    const res = await call('DELETE', `${orderId}/refund-mark`);
    expect([res.status, res.body.error?.details?.code]).toEqual([409, 'payment_refund_recorded']);
  });

  it('sends, issues and takes off the stock nothing a second time once a sent order is paid again', async () => {
    await h.em().execute(`update "settings" set "global_value" = 'true'::jsonb where "code" = 'orders.stock.consume_on_sent'`);
    await h.settings.cache.invalidate('orders.stock.consume_on_sent');
    const { orderId, paymentId, total } = await both();
    await invoice(orderId);
    await move(orderId, 'on_hold');
    await move(orderId, 'shipment_sent');
    const counts = async () =>
      (
        await h.em().execute<object[]>(
          `select (select sum("on_hand")::int from "stock_levels" where "product_id" = ?) as on_hand,
                  (select count(*)::int from "invoices" where "order_id" = ?) as invoices,
                  (select count(*)::int from "shipments" where "order_id" = ?) as shipments,
                  (select "sent_at"::text from "orders" where "id" = ?) as sent_at`,
          [SEED_PRODUCT_101_ID, orderId, orderId, orderId],
        )
      )[0];
    const before = await counts();

    await refund(paymentId, total);
    const events = await announced(orderId, async () => expect((await call('DELETE', `${orderId}/refund-mark`)).status).toBe(200));
    expect(events.map((event) => event.name)).toEqual(['order.payment_status_changed.v1']);
    expect(await counts()).toEqual(before);

    await move(orderId, 'shipment_sent');
    expect(await counts()).toEqual(before);
  });
});
