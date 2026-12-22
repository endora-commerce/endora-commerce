import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ReceivePaymentPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Order, Payment } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { PR_CHANNEL_A, clearProductReviews, resetReviewSettings } from '../../helpers/seed-product-reviews.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  ADMIN_COOKIE,
  CUSTOMER_COOKIE,
  anyReasonId,
  resetReturnGraph,
  seedReturnableOrder,
} from '../returns/helpers.js';

/**
 * `specs/215-product-reviews/` FR-012, ruling OQ-7 — a complaint settled with money keeps the
 * verified-purchase mark whichever way the money went back.
 *
 * A gateway that reports the whole payment refunded sets the order `refunded`; a bank transfer never
 * does. The buyer kept the goods either way, so the answer has to be the same.
 */
const ADAPTER = 'review_refund_parity_gateway';
const PAID = 100;

describe('product_reviews — the mark after money went back, by payment method', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    gatewayRefundRegistryOf(h.container).register(
      { adapterKey: ADAPTER, refund: async () => ({ state: 'issued', externalReference: `re_${randomUUID()}` }) },
      'payments',
    );
  }, 120_000);

  afterEach(async () => {
    await clearProductReviews(h);
    await resetReviewSettings(h);
  });

  afterAll(async () => {
    if (h) gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  /** A completed order of two units of the product, paid 100.00 by the given means. */
  async function paidOrder(means: 'bank_transfer' | 'gateway') {
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), {
      lines: [{ quantity: 2, productId: SEED_PRODUCT_101_ID }],
    });
    const paymentId = await withSystemScope('test: pay the order', async () => {
      const em = h.em().fork();
      const order = await em.findOneOrFail(Order, { id: orderId });
      order.paymentStatus = 'paid';
      order.subtotal = PAID.toFixed(2);
      order.total = PAID.toFixed(2);
      await em.execute(`update "order_items" set "unit_price" = 50, "line_total" = 100 where "id" = ?`, [itemIds[0]]);
      if (means === 'gateway') {
        order.paymentMethodSnapshot = { code: ADAPTER, name: 'Parity gateway', kind: 'gateway', adapter: ADAPTER };
      }
      const payment = em.create(Payment, {
        orderId,
        paymentMethodId: order.paymentMethodId,
        status: 'paid',
        amount: PAID.toFixed(2),
        currency: 'PLN',
      });
      em.persist(payment);
      await em.flush();
      return payment.id;
    });
    return { orderId, itemId: itemIds[0]!, paymentId, means };
  }
  type Paid = Awaited<ReturnType<typeof paidOrder>>;

  /** Settles a case of `units` with a refund of `amount`. */
  async function settle(order: Paid, kind: 'complaint' | 'return', units: number, amount: number): Promise<void> {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: {
        orderId: order.orderId,
        kind,
        lines: [{ orderItemId: order.itemId, quantity: units, reasonId: await anyReasonId(h.em()) }],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id, items } = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${id}/authorize`, cookies: ADMIN_COOKIE });
    await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${id}/transition`,
      cookies: ADMIN_COOKIE,
      payload: { to: 'received' },
    });
    const settled = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType: 'refund',
        lines: [{ returnCaseItemId: items[0]!.id, approvedRefundAmount: amount }],
        refundPaymentMethodId: randomUUID(),
      },
    });
    expect(settled.statusCode, settled.body).toBe(200);
  }

  /** The gateway's webhook: the whole payment was refunded. */
  const reportFullRefund = (order: Paid) =>
    withSystemScope('test: the gateway webhook', () =>
      h.container.resolve<ReceivePaymentPort>('receivePaymentPort').reflectRefund({
        paymentId: order.paymentId,
        refundedAmount: PAID,
        currency: 'PLN',
        fullyRefunded: true,
      }),
    );

  const paymentStatusOf = (order: Paid) =>
    withSystemScope(
      'test: read the order',
      async () => (await h.em().fork().findOneOrFail(Order, { id: order.orderId })).paymentStatus,
    );

  async function verificationOfNewReview(): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/product-reviews',
      cookies: CUSTOMER_COOKIE,
      headers: { 'x-sales-channel': PR_CHANNEL_A },
      payload: { productId: SEED_PRODUCT_101_ID, rating: 1 },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { verification: string } }).data.verification;
  }

  /** Each scenario's order must not verify the next one's review. */
  const retire = (order: Paid) =>
    withSystemScope('test: retire the order', () =>
      h.em().fork().nativeUpdate(Order, { id: order.orderId }, { paymentStatus: 'failed' }),
    );

  it('a complaint refunded in full by bank transfer leaves the order paid and grants the mark', async () => {
    const order = await paidOrder('bank_transfer');
    await settle(order, 'complaint', 2, PAID);
    expect(await paymentStatusOf(order)).toBe('paid');
    expect(await verificationOfNewReview()).toBe('order');
    await retire(order);
  });

  it('a complaint refunded in full through a gateway sets the order refunded and still grants the mark', async () => {
    const order = await paidOrder('gateway');
    await settle(order, 'complaint', 2, PAID);
    await reportFullRefund(order);
    expect(await paymentStatusOf(order)).toBe('refunded');
    expect(await verificationOfNewReview()).toBe('order');
    await retire(order);
  });

  it('a full refund without a complaint does not grant the mark', async () => {
    const order = await paidOrder('gateway');
    await reportFullRefund(order);
    expect(await paymentStatusOf(order)).toBe('refunded');
    expect(await verificationOfNewReview()).toBe('none');
    await retire(order);
  });

  it('one unit returned and the other refunded by a complaint: the same mark by either means', async () => {
    for (const means of ['bank_transfer', 'gateway'] as const) {
      const order = await paidOrder(means);
      await settle(order, 'return', 1, 50);
      await settle(order, 'complaint', 1, 50);
      if (means === 'gateway') await reportFullRefund(order);
      expect(await verificationOfNewReview(), means).toBe('order');
      await clearProductReviews(h);
      await retire(order);
    }
  });

  it('every unit returned does not grant the mark, by either means', async () => {
    for (const means of ['bank_transfer', 'gateway'] as const) {
      const order = await paidOrder(means);
      await settle(order, 'return', 2, PAID);
      if (means === 'gateway') await reportFullRefund(order);
      expect(await verificationOfNewReview(), means).toBe('none');
      await clearProductReviews(h);
      await retire(order);
    }
  });
});
