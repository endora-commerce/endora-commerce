import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { Order, OrderAppliedPromotion, OrderItem } from '../../helpers/package-entities.js';

/**
 * Issue #2537 — an order's lines and the promotions applied to it are the
 * order's own rows: a buyer of another Organization reads none of them, and is
 * answered as for an unknown order, while the order's own buyer reads both.
 */
describe('Order lines and applied promotions follow their order', () => {
  let h: BackendServerHandle;
  const customer = { cookies: { b2b_session: 'stub-customer-session' } };
  const foreignBuyer = { cookies: { b2b_session: 'stub-customer-session-other-org' } };
  let orderId = '';
  const productId = randomUUID();
  const promotionId = randomUUID();
  const couponId = randomUUID();

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const order = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: randomUUID(),
      status: 'new',
      deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: { code: 'pm', name: 'PM', kind: 'bank_transfer' },
      subtotal: '10.00',
      taxTotal: '0.00',
      discountTotal: '1.00',
      deliveryTotal: '0.00',
      total: '9.00',
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    orderId = order.id;
    // A line, and the coupon promotion the order was placed with.
    await em.persist([
      em.create(OrderItem, {
        orderId,
        productId,
        productSnapshot: { sku: `2537-${productId.slice(0, 8)}`, name: '2537 line', primaryAssetUrl: null },
        quantity: 1,
        unitPrice: '10.0000',
        taxRate: '0.0000',
        lineTotal: '10.00',
      }),
      em.create(OrderAppliedPromotion, { orderId, promotionId, couponId, amount: '1.00', currency: 'PLN' }),
    ]).flush();
    await seedOtherTestCustomer(em);
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('answers a buyer of another Organization with the unknown-order 404, serving no line and no applied promotion', async () => {
    const foreign = await h.app.inject({ method: 'GET', url: `/api/v1/orders/${orderId}`, ...foreignBuyer });
    const unknown = await h.app.inject({ method: 'GET', url: `/api/v1/orders/${randomUUID()}`, ...foreignBuyer });
    const withoutRequestId = (res: { json(): unknown }) => {
      const { requestId: _requestId, ...rest } = (res.json() as { error: Record<string, unknown> }).error;
      return rest;
    };
    expect(unknown.statusCode).toBe(404);
    expect(foreign.statusCode).toBe(404);
    expect(withoutRequestId(foreign)).toEqual(withoutRequestId(unknown));
    expect(foreign.body).not.toContain(productId);
    expect(foreign.body).not.toContain(promotionId);
  });

  it('serves the order’s own buyer its line and its applied promotion', async () => {
    const own = await h.app.inject({ method: 'GET', url: `/api/v1/orders/${orderId}`, ...customer });
    expect(own.statusCode, own.body).toBe(200);
    const data = (
      own.json() as {
        data: { items: Array<{ productId: string }>; appliedPromotions: Array<{ promotionId: string; couponId: string | null }> };
      }
    ).data;
    expect(data.items.map((item) => item.productId)).toEqual([productId]);
    expect(data.appliedPromotions).toEqual([expect.objectContaining({ promotionId, couponId })]);
  });
});
