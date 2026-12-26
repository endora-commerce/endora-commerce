import { decimalSum, percentOfHalfUp } from '@endora-commerce/contracts';
import { Cart } from '../../helpers/package-entities.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
 * Feature 036 (US3) — placeOrder recomputes the cart's coupon discount via the
 * promotion engine and stamps `promotionCode` + `discountTotal` on the Order,
 * with `total` reduced by the discount.
 */
describe('placeOrder — coupon discount stamped on the order (feature 036)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedCartForStubCustomer(h.em());

    // Arrange a 10%-off coupon and apply it to the stub customer's cart.
    const promotionService = promotionServiceFor(h);
    await promotionService.upsert({
      code: 'CHECKOUT10',
      name: 'Checkout 10% off',
      kind: 'percentage_off',
      value: 10,
    });
    const em = h.em();
    const cart = await em.findOne(Cart, { customerAccountId: TEST_CUSTOMER_ID, status: 'active' });
    cart!.appliedPromotionCode = 'CHECKOUT10';
    // Issue #251 — the promotion engine's channel gate is live in every
    // composition now (`salesChannelMembership` used to be optional and this
    // rig omitted it). `upsert` binds the promotion to the system-default
    // channel, and a cart that resolved to **no** channel matches no
    // channel-bound promotion — FR-005, fail closed. `seedCartForStubCustomer`
    // leaves `salesChannelId` unset, which no real cart is (D-47…D-51), so the
    // cart is placed in the default channel here.
    cart!.salesChannelId = (await h.salesChannels.resolver.getSystemDefault()).id;
    await em.persist(cart!).flush();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('reflects the discount in promotionCode, discountTotal, and total', async () => {
    const registry = new PaymentAdapterRegistry();
    for (const a of builtInPaymentAdapters()) registry.register(a, 'payments');
    const service = new OrderService(
      h.em,
      new EventBus() as OrderEventBus,
      undefined,
      undefined,
      undefined,
      {
      commandBus: orderPlacementCommandBus(h),
      neighbours: orderServiceNeighbours(h.em),
        // Issue #124 — a rig states its own tax authority. `OrderService` has no
        // fallback rate, so an order it cannot price is refused rather than taxed
        // at a figure nobody configured.
        resolveTaxRate: async () => 0.23,
        paymentAdapters: () => registry,
        orderStatusRegistry: () => new EnumOrderStatusRegistry(),
        promotion: promotionServiceFor(h),
      },
    );

    const order = await service.placeOrder(
      { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
      {
        deliveryAddressId: '00000000-0000-4000-8000-0000000000d1',
        billingAddressId: '00000000-0000-4000-8000-0000000000d2',
        deliveryMethodId: '00000000-0000-4000-8000-0000000000e1',
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    );

    // Issue #1350 — 10 % of what the buyer pays for the goods: the gross,
    // net plus the VAT per rate on the nets, not 10 % of the net.
    // (Seeded goods carry 23 %; the order's own VAT is after the discount since issue #926.)
    const goodsGross = decimalSum(order.subtotal, percentOfHalfUp(order.subtotal, 23));
    expect(Number(order.taxTotal)).toBeGreaterThan(0);
    const expectedDiscount = Number(
      percentOfHalfUp(goodsGross, 10),
    );

    expect(order.promotionCode).toBe('CHECKOUT10');
    expect(Number(order.discountTotal)).toBeCloseTo(expectedDiscount, 2);
    expect(expectedDiscount).toBeGreaterThan(0);

    // total = goods gross + delivery + surcharge − discount
    const expectedTotal =
      Math.round(
        (Number(goodsGross) +
          Number(order.deliveryTotal) -
          expectedDiscount) *
          100,
      ) / 100;
    expect(Number(order.total)).toBeCloseTo(expectedTotal, 2);
  });
});
