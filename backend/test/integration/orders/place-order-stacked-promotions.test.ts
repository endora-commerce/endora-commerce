import { compareDecimals, decimalSum, moneyDifference } from '@endora-commerce/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

import { seedCartForStubCustomer, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

import { EventBus } from '@endora-commerce/platform/events';

import { OrderService, type OrderEventBus } from '../../../../packages/modules/orders/dist/backend/services/order-service.js';

import { PaymentAdapterRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/payment-adapter-registry.js';

import { EnumOrderStatusRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/order-status-registry.port.js';

import { builtInPaymentAdapters } from '../../../../packages/modules/payments/src/backend/adapters/built-in-adapters.js';

import { promotionServiceFor } from '../../helpers/promotion-service.js';

import { orderPlacementCommandBus, orderServiceNeighbours } from '../../helpers/orders-neighbour-ports.js';

/**
 * Issue #855 — stacked automatic promotions whose amounts together exceed what
 * the buyer pays for the goods must not place an order below zero.
 *
 * The seeded basket is 2 × 19.99 net at 23 % (goods gross 49.18), picked up
 * (delivery 0.00), paid by bank transfer. Two automatic promotions of 30.00
 * each are each below 49.18 and together above it.
 */
const GOODS_GROSS = '49.18';

describe('placeOrder — stacked promotions never make the total negative (issue #855)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    await h.em().getConnection().execute('truncate table promotions cascade');
    await seedCartForStubCustomer(h.em());
  });

  function orderService(): OrderService {
    const registry = new PaymentAdapterRegistry();
    for (const a of builtInPaymentAdapters()) registry.register(a, 'payments');
    return new OrderService(h.em, new EventBus() as OrderEventBus, undefined, undefined, undefined, {
      commandBus: orderPlacementCommandBus(h),
      neighbours: orderServiceNeighbours(h.em),
      resolveTaxRate: async () => 0.23,
      paymentAdapters: () => registry,
      orderStatusRegistry: () => new EnumOrderStatusRegistry(),
      promotion: promotionServiceFor(h),
    });
  }

  async function place() {
    const order = await orderService().placeOrder(
      { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
      {
        deliveryAddressId: '00000000-0000-4000-8000-0000000000d1',
        billingAddressId: '00000000-0000-4000-8000-0000000000d2',
        deliveryMethodId: '00000000-0000-4000-8000-0000000000e1',
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    );
    const items = await h
      .em()
      .getConnection()
      .execute(`select * from order_items where order_id = ?`, [order.id]);
    return { order, items: items as Array<Record<string, unknown>> };
  }

  function expectNonNegative(order: { subtotal: string; taxTotal: string; deliveryTotal: string; discountTotal: string; total: string }) {
    // The basket's goods gross before any discount: 2 × 19.99 at 23 %. Not
    // `subtotal + taxTotal`, which on the VAT line is the VAT after the discount.
    const goodsGross = GOODS_GROSS;
    expect(compareDecimals(order.taxTotal, 0), `taxTotal ${order.taxTotal}`).toBeGreaterThanOrEqual(0);
    expect(compareDecimals(order.total, 0), `total ${order.total}`).toBeGreaterThanOrEqual(0);
    // The goods discount never exceeds what the goods cost.
    expect(
      compareDecimals(moneyDifference(order.discountTotal, '0'), decimalSum(goodsGross, order.deliveryTotal)),
      `discount ${order.discountTotal} > goods ${goodsGross} + delivery ${order.deliveryTotal}`,
    ).toBeLessThanOrEqual(0);
  }

  it('two automatic amount_off_cart actions of 30.00 each', async () => {
    const promotions = promotionServiceFor(h);
    await promotions.upsert({ name: 'A 30', priority: 20, action: { type: 'amount_off_cart', amount: 30, currency: 'PLN' }, rule: { kind: 'all' } });
    await promotions.upsert({ name: 'B 30', priority: 10, action: { type: 'amount_off_cart', amount: 30, currency: 'PLN' }, rule: { kind: 'all' } });
    const { order } = await place();
    expectNonNegative(order);
    expect(order.total).toBe('0.00');
  });

  it('two automatic legacy amount_off promotions of 30.00 each', async () => {
    const promotions = promotionServiceFor(h);
    await promotions.upsert({ name: 'legacy A 30', priority: 20, kind: 'amount_off', value: 30, currency: 'PLN' });
    await promotions.upsert({ name: 'legacy B 30', priority: 10, kind: 'amount_off', value: 30, currency: 'PLN' });
    const { order } = await place();
    expectNonNegative(order);
    expect(order.total).toBe('0.00');
  });

  it('an automatic action of 30.00 followed by a legacy amount_off of 30.00', async () => {
    const promotions = promotionServiceFor(h);
    await promotions.upsert({ name: 'action 30', priority: 20, action: { type: 'amount_off_cart', amount: 30, currency: 'PLN' }, rule: { kind: 'all' } });
    await promotions.upsert({ name: 'legacy 30', priority: 10, kind: 'amount_off', value: 30, currency: 'PLN' });
    const { order } = await place();
    expectNonNegative(order);
    expect(order.total).toBe('0.00');
  });
});
