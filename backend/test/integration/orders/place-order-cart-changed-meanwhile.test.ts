import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EventBus } from '@endora-commerce/platform/events';
import { OrderService, type OrderEventBus } from '../../../../packages/modules/orders/dist/backend/services/order-service.js';
import { PaymentAdapterRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/payment-adapter-registry.js';
import { EnumOrderStatusRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/order-status-registry.port.js';
import { builtInPaymentAdapters } from '../../../../packages/modules/payments/src/backend/adapters/built-in-adapters.js';
import type { CartService } from '../../../../packages/modules/carts/src/backend/services/cart-service.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { orderPlacementCommandBus, orderServiceNeighbours } from '../../helpers/orders-neighbour-ports.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { SEED_PAYMENT_METHOD_ID, seedCartForStubCustomer } from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * A cart changed while an order is placed from it. The change is made and committed when placement
 * asks whether the payment method may be used: after it read the cart, before it closes it (issue #3526).
 */
describe('placeOrder — a cart changed meanwhile', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let meanwhile: (() => Promise<unknown>) | null = null;
  /** Run while the payment is being started: the cart is closed and not yet committed. */
  let whilePaying: (() => Promise<unknown>) | null = null;
  /** The orders a payment was started for. */
  let started: string[] = [];

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(query, params) as Promise<T[]>;
  const carts = () => h.container.resolve<CartService>('cartService');
  const actor = () => ({ customer: { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID, salesChannelId: channelId } });
  const add = (productId: string) => carts().addItem(actor(), { productId, quantity: 1 });

  function place() {
    const registry = new PaymentAdapterRegistry();
    for (const adapter of builtInPaymentAdapters()) {
      const start = adapter.onStorefrontOrderCreated.bind(adapter);
      registry.register(
        Object.assign(adapter, {
          validateUseOnStorefront: async () => {
            const change = meanwhile;
            meanwhile = null;
            await change?.();
            return true;
          },
          onStorefrontOrderCreated: async (ctx: Parameters<typeof start>[0]) => {
            started.push(ctx.orderId);
            await whilePaying?.();
            return start(ctx);
          },
        }),
        'payments',
      );
    }
    const service = new OrderService(h.em, new EventBus() as OrderEventBus, undefined, undefined, undefined, {
      commandBus: orderPlacementCommandBus(h),
      neighbours: orderServiceNeighbours(h.em),
      paymentAdapters: () => registry,
      resolveTaxRate: async () => 0.23,
      orderStatusRegistry: () => new EnumOrderStatusRegistry(),
    });
    return service.placeOrder(
      { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
      {
        deliveryAddressId: '00000000-0000-4000-8000-0000000000d1',
        billingAddressId: '00000000-0000-4000-8000-0000000000d2',
        deliveryMethodId: '00000000-0000-4000-8000-0000000000e1',
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    );
  }

  const ordered = async (orderId: string) =>
    (await sql<{ p: string }>(`select "product_id"::text as "p" from "order_items" where "order_id" = ?`, [orderId])).map((r) => r.p);
  const ordersPlaced = async () => Number((await sql<{ n: string }>(`select count(*) as "n" from "orders" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n);
  interface OpenCart { id: string; products: string[]; lines: string[] }
  const openCarts = () =>
    sql<OpenCart>(
      `select c."id"::text,
              array(select i."product_id"::text from "cart_items" i where i."cart_id" = c."id" order by i."created_at") as "products",
              array(select i."id"::text from "cart_items" i where i."cart_id" = c."id" order by i."created_at") as "lines"
         from "carts" c where c."customer_account_id" = ? and c."sales_channel_id" = ? and c."status" = 'active'`,
      [TEST_CUSTOMER_ID, channelId],
    );
  const openCart = async () => (await openCarts())[0]!;
  const setColumns = (set: string) => async () => sql(`update "carts" set ${set} where "id" = ?`, [(await openCart()).id]);
  const changed = { statusCode: 409, code: 'VERSION_CONFLICT', details: { code: 'cart_changed' } };

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedCartForStubCustomer(h.em());
    channelId = await systemDefaultSalesChannelId(h.em());
  }, 60_000);
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    started = [];
    meanwhile = null;
    whilePaying = null;
    await emptyCustomerBasket(h, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId });
    await sql(`update "carts" set "approval_status" = 'not_required', "source_quote_request_id" = null, "applied_promotion_code" = null, "buying_for_organization_id" = null, "buying_for_terms" = null where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
    await add(SEED_PRODUCT_101_ID);
  });

  it('a product added meanwhile goes into the next cart, not into the order', async () => {
    const before = await openCart();
    let added: OpenCart | null = null;
    meanwhile = async () => {
      await add(SEED_PRODUCT_102_ID);
      added = await openCart();
    };
    const order = await place();
    expect(await ordered(order.id)).toEqual([SEED_PRODUCT_101_ID]);
    const next = await openCarts();
    expect(next).toMatchObject([{ products: [SEED_PRODUCT_102_ID], lines: [added!.lines[1]] }]);
    expect(next[0]!.id).not.toBe(before.id);
    expect(started).toEqual([order.id]);
    expect(
      await sql(`select "action", "actor_id"::text as "actor", "metadata"->>'fromCartId' as "from" from "cart_audit_entries" where "cart_id" = ?`, [next[0]!.id]),
    ).toEqual([{ action: 'line_added', actor: TEST_CUSTOMER_ID, from: before.id }]);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the same product is added again', () => add(SEED_PRODUCT_101_ID)],
    ['a quantity is changed', async () => carts().updateItem(actor(), (await openCart()).lines[0]!, 3)],
    ['a line is removed', async () => carts().removeItem(actor(), (await openCart()).lines[0]!)],
    ['a coupon is stored', setColumns(`"applied_promotion_code" = 'MEANWHILE'`)],
    ['the payer changes', setColumns(`"buying_for_organization_id" = "organization_id", "buying_for_terms" = 'payer'`)],
    ['the approval changes', setColumns(`"approval_status" = 'pending'`)],
    ['the quote mark changes', setColumns(`"source_quote_request_id" = '00000000-0000-4000-8000-00000000abcd'`)],
  ])('is refused before a payment is started when %s', async (_name, change) => {
    const [orders, cart] = [await ordersPlaced(), await openCart()];
    meanwhile = change;
    await expect(place()).rejects.toMatchObject(changed);
    expect(started).toEqual([]);
    expect(await ordersPlaced()).toBe(orders);
    expect((await openCart()).id).toBe(cart.id);
  });

  it('places the order at the second attempt after a change', async () => {
    meanwhile = async () => carts().updateItem(actor(), (await openCart()).lines[0]!, 3);
    await expect(place()).rejects.toMatchObject(changed);
    const order = await place();
    expect(await sql(`select "quantity" from "order_items" where "order_id" = ?`, [order.id])).toEqual([{ quantity: 3 }]);
    expect(started).toEqual([order.id]);
  });

  it('a page opened meanwhile does not stop the order', async () => {
    meanwhile = () => carts().touch(actor());
    await expect(place()).resolves.toMatchObject({ id: expect.any(String) as string });
  });

  it('places one of two orders from the same cart and starts one payment', async () => {
    const orders = await ordersPlaced();
    const results = await Promise.allSettled([place(), place()]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });
    expect(started).toHaveLength(1);
    expect(await ordersPlaced()).toBe(orders + 1);
  });

  it('refuses the second order when both read the cart before either closed it', async () => {
    let first: Awaited<ReturnType<typeof place>> | null = null;
    meanwhile = async () => {
      first = await place();
    };
    await expect(place()).rejects.toMatchObject(changed);
    expect(started).toEqual([first!.id]);
  });

  it('while the payment is being started the cart is read and opened at once, and an add goes into the next cart', async () => {
    let adding: Promise<unknown> = Promise.resolve();
    whilePaying = async () => {
      expect((await carts().getOrCreateForCustomer(actor().customer)).status).toBe('active');
      expect(await carts().touch(actor())).toBeNull();
      adding = add(SEED_PRODUCT_102_ID);
      await new Promise((resolve) => setTimeout(resolve, 300));
    };
    const order = await place();
    await adding;
    expect(await ordered(order.id)).toEqual([SEED_PRODUCT_101_ID]);
    expect(await openCarts()).toMatchObject([{ products: [SEED_PRODUCT_102_ID] }]);
  });

  it('a cart write that waits longer than its bound is refused and changes nothing', async () => {
    const { id } = await openCart();
    await h.em().fork().transactional(async (holder) => {
      await holder.execute(`select "id" from "carts" where "id" = ? for update`, [id]);
      await expect(add(SEED_PRODUCT_102_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'VERSION_CONFLICT',
        details: { code: 'cart_busy' },
      });
    });
    expect(await openCarts()).toMatchObject([{ id, products: [SEED_PRODUCT_101_ID] }]);
  }, 30_000);
});
