import { compareDecimals, decimalSum, moneyDifference } from '@endora-commerce/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

import { seedCartForStubCustomer, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';

import { Cart, Promotion, WarehouseChannelAssignment } from '../../helpers/package-entities.js';

import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';

import { DEFAULT_WAREHOUSE_ID } from '@endora-commerce/mod-inventory/backend';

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
 *
 * The basket and the promotions live on a sales channel of this file's own:
 * the promotions are bound to it alone, so they never reach another file's
 * basket, and an automatic promotion another file created (bound to the
 * default channel) never reaches this one. Each test removes the promotions it
 * created, by id.
 */
const GOODS_GROSS = '49.18';
const ADMIN = { b2b_session: 'stub-admin-session' };
const CHANNEL_CODE = 'stacked-promotions-855';

describe('placeOrder — stacked promotions never make the total negative (issue #855)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/sales-channels',
      cookies: ADMIN,
      payload: {
        code: CHANNEL_CODE,
        name: { 'en-US': 'Stacked promotions (#855)' },
        languages: ['en-US'],
        defaultLanguage: 'en-US',
        currencies: ['PLN'],
        defaultCurrency: 'PLN',
        active: true,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    channelId = (res.json() as { id: string }).id;
    // The buyer shops on it, it carries the basket's product, and it ships from the default warehouse.
    await addOrganizationChannels(h, TEST_ORGANIZATION_ID, [CHANNEL_CODE]);
    await h.salesChannels.membershipService.addToChannel(channelId, 'product', SEED_PRODUCT_101_ID);
    const em = h.em();
    em.create(WarehouseChannelAssignment, { warehouseId: DEFAULT_WAREHOUSE_ID, salesChannelId: channelId, isDefault: true, sortOrder: 0 });
    await em.flush();
  });
  afterAll(async () => {
    if (h) await h.em().nativeDelete(Cart, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId, status: 'active' });
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    await seedCartForStubCustomer(h.em(), channelId);
  });
  afterEach(async () => {
    if (created.length > 0) await h.em().nativeDelete(Promotion, { id: { $in: created } });
    created = [];
  });

  /** Creates an automatic promotion bound to this file's channel alone. */
  async function promotion(input: Parameters<ReturnType<typeof promotionServiceFor>['create']>[0]): Promise<void> {
    const row = await promotionServiceFor(h).create(input);
    created.push(row.id);
    await h.salesChannels.membershipService.replaceChannelsForEntity('promotion', row.id, [channelId]);
  }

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
        salesChannelId: channelId,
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
    await promotion({ name: 'A 30', priority: 20, action: { type: 'amount_off_cart', amount: 30, currency: 'PLN' }, rule: { kind: 'all' } });
    await promotion({ name: 'B 30', priority: 10, action: { type: 'amount_off_cart', amount: 30, currency: 'PLN' }, rule: { kind: 'all' } });
    const { order } = await place();
    expectNonNegative(order);
    expect(order.total).toBe('0.00');
  });

  it('two automatic legacy amount_off promotions of 30.00 each', async () => {
    await promotion({ name: 'legacy A 30', priority: 20, kind: 'amount_off', value: 30, currency: 'PLN' });
    await promotion({ name: 'legacy B 30', priority: 10, kind: 'amount_off', value: 30, currency: 'PLN' });
    const { order } = await place();
    expectNonNegative(order);
    expect(order.total).toBe('0.00');
  });

  it('an automatic action of 30.00 followed by a legacy amount_off of 30.00', async () => {
    await promotion({ name: 'action 30', priority: 20, action: { type: 'amount_off_cart', amount: 30, currency: 'PLN' }, rule: { kind: 'all' } });
    await promotion({ name: 'legacy 30', priority: 10, kind: 'amount_off', value: 30, currency: 'PLN' });
    const { order } = await place();
    expectNonNegative(order);
    expect(order.total).toBe('0.00');
  });
});
