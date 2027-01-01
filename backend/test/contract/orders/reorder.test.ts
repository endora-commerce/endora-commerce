import { Cart, CartItem } from '../../helpers/package-entities.js';
import { randomUUID } from 'crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrganizationPermissionPort } from '@endora-commerce/contracts';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';

import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';



import { cartWritePortOf, ordersNeighbourPorts } from '../../helpers/orders-neighbour-ports.js';

import { OrderReorderService } from '../../../../packages/modules/orders/dist/backend/services/order-reorder-service.js';

import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';

import { CustomerAccount } from '../../helpers/package-entities.js';
import { Order, OrderItem } from '../../helpers/package-entities.js';


/**
 * Feature 038 (US6) — reorder rebuilds the cart from a past order, gated by
 * the reorder-enabled setting, reporting unavailable lines (FR-026).
 */
describe('Order reorder', () => {
  let h: BackendServerHandle;
  /** The lines go into the basket of the reordering request's channel — here the default's. */
  let ctx: { customerAccountId: string; organizationId: string; salesChannelId: string };
  let orderId = '';
  const missingProductId = randomUUID();

  async function makeOrderWithItems(): Promise<string> {
    const em = h.em();
    const order = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      // A real channel: an operator's reorder seeds the basket of the order's
      // own channel (`specs/154-sales-channel-access/`).
      salesChannelId: ctx.salesChannelId,
      status: 'completed',
      deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: { code: 'pm', name: 'PM', kind: 'bank_transfer' },
      subtotal: '30.00',
      taxTotal: '0.00',
      deliveryTotal: '0.00',
      total: '30.00',
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    const items = [
      em.create(OrderItem, {
        orderId: order.id,
        productId: SEED_PRODUCT_101_ID,
        productSnapshot: { sku: 'P101', name: 'Product 101', primaryAssetUrl: null },
        quantity: 2,
        unitPrice: '10.00',
        taxRate: '0.0000',
        lineTotal: '20.00',
      }),
      em.create(OrderItem, {
        orderId: order.id,
        productId: missingProductId,
        productSnapshot: { sku: 'GONE', name: 'Discontinued', primaryAssetUrl: null },
        quantity: 1,
        unitPrice: '10.00',
        taxRate: '0.0000',
        lineTotal: '10.00',
      }),
    ];
    await em.persist(items).flush();
    return order.id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    ctx = {
      customerAccountId: TEST_CUSTOMER_ID,
      organizationId: TEST_ORGANIZATION_ID,
      salesChannelId: await systemDefaultSalesChannelId(h.em()),
    };
    orderId = await makeOrderWithItems();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * Feature 075 — the service reseeds the cart through `carts`' published
   * `cartWritePort` instead of writing `Cart` and `CartItem` itself, and reads
   * the products and the buyer through their owners' ports. The real
   * implementations are used, so what this rig exercises is the same path the
   * composed service takes.
   */
  function reorderService(
    resolveReorderEnabled: (salesChannelId: string) => Promise<boolean>,
    mailer?: InMemoryMailer,
  ): OrderReorderService {
    const ports = ordersNeighbourPorts(h.em);
    return new OrderReorderService(
      h.em,
      cartWritePortOf(h),
      ports.catalogProductRead,
      ports.customerAccountRead,
      h.container.resolve<OrganizationPermissionPort>('organizationPermissionPort'),
      resolveReorderEnabled,
      mailer,
      undefined,
      // Spec 202 — the operator's line check; every line passes here, it is not this file's subject.
      { assertLinesInCategory: async () => undefined },
    );
  }

  it('rebuilds the cart from available items and reports the discontinued one', async () => {
    const svc = reorderService(async () => true);
    const result = await svc.reorder(orderId, ctx, { lineCheck: { kind: 'buyer' } });
    expect(result.unavailableItems).toHaveLength(1);
    expect(result.unavailableItems[0]).toMatchObject({ productId: missingProductId, reason: 'discontinued' });

    const em = h.em();
    const cart = await em.findOne(Cart, { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID, status: 'active' });
    const cartItems = await em.find(CartItem, { cartId: cart!.id });
    expect(cartItems).toHaveLength(1);
    expect(cartItems[0]!.productId).toBe(SEED_PRODUCT_101_ID);
  });

  it('is refused when reorder is disabled for the scope (403)', async () => {
    const svc = reorderService(async () => false);
    await expect(svc.reorder(orderId, ctx, { lineCheck: { kind: 'buyer' } })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('notifies the customer when reordered on their behalf', async () => {
    const acct = await h.em().findOne(CustomerAccount, { id: TEST_CUSTOMER_ID });
    const mailer = new InMemoryMailer();
    const svc = reorderService(async () => true, mailer);
    // Spec 202 (review 3a) — an operator's reorder names the administrator its lines are checked for.
    await svc.reorder(orderId, ctx, { notifyCustomer: true, lineCheck: { kind: 'admin', adminUserId: TEST_ADMIN_ID } });
    if (acct?.email) {
      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0]!.to).toBe(acct.email);
    }
  });

  it('exposes the customer reorder endpoint', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderId}/reorder`,
      cookies: { b2b_session: 'stub-customer-session' },
    });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: { cartId: string; unavailableItems: unknown[] } }).data;
    expect(data.cartId).toBeTruthy();
    expect(Array.isArray(data.unavailableItems)).toBe(true);
  });

  it('exposes the admin reorder endpoint', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/reorder`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { cartId: string } }).data.cartId).toBeTruthy();
  });
});
