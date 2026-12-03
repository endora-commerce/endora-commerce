import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { seedCartForStubCustomer, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { EventBus } from '@endora-commerce/platform/events';
import { adminCreateOrderRequestSchema, placeOrderRequestSchema } from '@endora-commerce/contracts';
import { OrderService, type OrderEventBus } from '../../../../packages/modules/orders/dist/backend/services/order-service.js';
import { PaymentAdapterRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/payment-adapter-registry.js';
import { EnumOrderStatusRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/order-status-registry.port.js';
import { builtInPaymentAdapters } from '../../../../packages/modules/payments/src/backend/adapters/built-in-adapters.js';
import { orderPlacementCommandBus, orderServiceNeighbours } from '../../helpers/orders-neighbour-ports.js';

/**
 * A real channel: an admin-created order naming no channel is refused with 404.
 * Set in `beforeAll`.
 */
let orderChannelId: string;
const DELIVERY_ADDRESS_ID = '00000000-0000-4000-8000-0000000000d1';
const BILLING_ADDRESS_ID = '00000000-0000-4000-8000-0000000000d2';
const DELIVERY_METHOD_ID = '00000000-0000-4000-8000-0000000000e1';

/**
 * Feature 038 (US3) — a sales rep / admin builds an order for a customer; the
 * order is created on-behalf (status new, awaiting payment) and the customer
 * can pay it. Plus the FR-035 minimum-order-value gate.
 */
describe('Admin create order on behalf (US3)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    orderChannelId = await systemDefaultSalesChannelId(h.em());
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('creates an order on behalf of the customer (status new, attributed to the admin)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: orderChannelId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
        deliveryMethodId: DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: DELIVERY_ADDRESS_ID,
        billingAddressId: BILLING_ADDRESS_ID,
      },
    });
    expect(res.statusCode).toBe(201);
    const order = (res.json() as { data: { status: string; placedOnBehalfByAdminUserId: string | null } }).data;
    expect(order.status).toBe('new');
    expect(order.placedOnBehalfByAdminUserId).toBeTruthy();
  });

  /**
   * The optional, opaque `origin` (feature 143, US10): accepted on this request
   * and on no other, validated for shape, and absent from the response.
   */
  it('accepts an optional origin and answers the order without it', async () => {
    const payload = {
      customerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: orderChannelId,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
      deliveryMethodId: DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      deliveryAddressId: DELIVERY_ADDRESS_ID,
      billingAddressId: BILLING_ADDRESS_ID,
    };
    const origin = { type: 'crm_opportunity', id: '00000000-0000-4000-8000-00000000c0de' };
    expect(adminCreateOrderRequestSchema.safeParse(payload).success).toBe(true);
    expect(adminCreateOrderRequestSchema.safeParse({ ...payload, origin }).success).toBe(true);
    expect(adminCreateOrderRequestSchema.safeParse({ ...payload, origin: { type: 'crm_opportunity' } }).success).toBe(false);
    expect(placeOrderRequestSchema.safeParse({ ...payload, origin }).data ?? {}).not.toHaveProperty('origin');

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { ...payload, origin },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as { data: Record<string, unknown> }).data).not.toHaveProperty('origin');

    const refused = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { ...payload, origin: { type: 'crm_opportunity', id: 'not-a-uuid' } },
    });
    expect(refused.statusCode, refused.body).toBe(400);
    expect((refused.json() as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });

  it('blocks placement below the minimum order value (FR-035)', async () => {
    await seedCartForStubCustomer(h.em());
    const registry = new PaymentAdapterRegistry();
    for (const a of builtInPaymentAdapters()) registry.register(a, 'payments');
    const service = new OrderService(h.em, new EventBus() as OrderEventBus, undefined, undefined, undefined, {
      commandBus: orderPlacementCommandBus(h),
      neighbours: orderServiceNeighbours(h.em),
      // Issue #124 — a rig states its own tax authority. `OrderService` has no
      // fallback rate, so an order it cannot price is refused rather than taxed
      // at a figure nobody configured.
      resolveTaxRate: async () => 0.23,
      paymentAdapters: () => registry,
      orderStatusRegistry: () => new EnumOrderStatusRegistry(),
      resolveMinOrderValue: async () => 999999,
    });

    await expect(
      service.placeOrder(
        { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
        {
          deliveryAddressId: DELIVERY_ADDRESS_ID,
          billingAddressId: BILLING_ADDRESS_ID,
          deliveryMethodId: DELIVERY_METHOD_ID,
          paymentMethodId: SEED_PAYMENT_METHOD_ID,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  /**
   * Issue #103 — the gate used to read `req.salesChannelId ?? ''`.
   *
   * An empty string is not a channel id, so the settings read behind
   * `resolveMinOrderValue` threw at the D-42 seam guard and the `.catch(() =>
   * 0)` around it reported "no minimum" — a configured minimum was therefore
   * ignored on every placement that did not name a channel. "No channel" is
   * `null`, which reads the platform-wide tier.
   */
  it('names an absent sales channel as null in the minimum-order-value read', async () => {
    await seedCartForStubCustomer(h.em());
    const seen: Array<string | null> = [];
    const registry = new PaymentAdapterRegistry();
    for (const a of builtInPaymentAdapters()) registry.register(a, 'payments');
    const service = new OrderService(h.em, new EventBus() as OrderEventBus, undefined, undefined, undefined, {
      commandBus: orderPlacementCommandBus(h),
      neighbours: orderServiceNeighbours(h.em),
      // Issue #124 — a rig states its own tax authority. `OrderService` has no
      // fallback rate, so an order it cannot price is refused rather than taxed
      // at a figure nobody configured.
      resolveTaxRate: async () => 0.23,
      paymentAdapters: () => registry,
      orderStatusRegistry: () => new EnumOrderStatusRegistry(),
      resolveMinOrderValue: async (salesChannelId) => {
        seen.push(salesChannelId);
        return 0;
      },
    });

    await service.placeOrder(
      { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
      {
        deliveryAddressId: DELIVERY_ADDRESS_ID,
        billingAddressId: BILLING_ADDRESS_ID,
        deliveryMethodId: DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    );

    expect(seen).toEqual([null]);
  });
});
