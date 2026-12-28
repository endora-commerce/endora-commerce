import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogProductReadPort, QuoteRequestReadPort, RfqCustomerPort } from '@endora-commerce/contracts';
import { EventBus } from '@endora-commerce/platform/events';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { OrderService, type OrderEventBus } from '../../../../packages/modules/orders/dist/backend/services/order-service.js';
import { PaymentAdapterRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/payment-adapter-registry.js';
import { EnumOrderStatusRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/order-status-registry.port.js';
import { builtInPaymentAdapters } from '../../../../packages/modules/payments/src/backend/adapters/built-in-adapters.js';
import { Cart } from '../../../../packages/modules/carts/dist/backend/entities/cart.entity.js';
import { CartConversionService } from '../../../../packages/modules/carts/dist/backend/services/cart-conversion-service.js';
import type { CartService } from '../../../../packages/modules/carts/dist/backend/services/cart-service.js';
import type { CartAbandonmentWorker } from '../../../../packages/modules/carts/src/backend/services/cart-abandonment-worker.js';
import { connectionPool } from '../../helpers/connection-pool.js';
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
  const ordered409 = { statusCode: 409, code: 'VERSION_CONFLICT', details: { code: 'cart_ordered' } };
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
    await expect(place()).rejects.toMatchObject(ordered409);
    expect(started).toEqual([first!.id]);
  });

  it('does not tell of an order when the cart was closed by something else', async () => {
    meanwhile = setColumns(`"status" = 'completed'`);
    await expect(place()).rejects.toMatchObject(changed);
    expect(started).toEqual([]);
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

  it('an order that waits longer than the bound for its cart is refused and changes nothing', async () => {
    const [orders, cart] = [await ordersPlaced(), await openCart()];
    await h.em().fork().transactional(async (holder) => {
      await holder.execute(`select "id" from "carts" where "id" = ? for update`, [cart.id]);
      await expect(place()).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT', details: { code: 'cart_busy' } });
    });
    expect(started).toEqual([]);
    expect(await ordersPlaced()).toBe(orders);
    expect(await openCarts()).toEqual([cart]);
  }, 30_000);

  it('an order that fails after a line moved to the next cart leaves the one cart open with every line', async () => {
    const orders = await ordersPlaced();
    let before: OpenCart | null = null;
    meanwhile = async () => {
      await add(SEED_PRODUCT_102_ID);
      before = await openCart();
    };
    whilePaying = () => Promise.reject(new Error('the provider failed'));
    await expect(place()).rejects.toThrow('the provider failed');
    expect(started).toHaveLength(1);
    expect(await ordersPlaced()).toBe(orders);
    expect(before!.products).toEqual([SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID]);
    expect(await openCarts()).toEqual([before]);
  });

  it('the abandonment sweep leaves a cart that is being ordered from and marks the others', async () => {
    const { id } = await openCart();
    const other = randomUUID();
    // Long ago, so that this sweep reaches these two carts and no other.
    await sql(`update "carts" set "last_activity_at" = '2000-01-01' where "id" = ?`, [id]);
    await sql(
      `insert into "carts" ("id", "anonymous_cart_token", "sales_channel_id", "status", "approval_status", "last_activity_at", "version", "created_at", "updated_at")
       values (?, ?, ?, 'active', 'not_required', '2000-01-01', 1, now(), now())`,
      [other, `sweep-${other}`, channelId],
    );
    let swept: unknown;
    whilePaying = async () => {
      swept = await h.container.resolve<CartAbandonmentWorker>('cartAbandonmentWorker').sweep(new Date('2000-03-01'));
    };
    const order = await place();
    expect(swept).toMatchObject({ abandonedCount: 1 });
    expect(await sql(`select "status" from "carts" where "id" = ?`, [other])).toEqual([{ status: 'abandoned' }]);
    expect(await sql(`select "status", "completed_order_id"::text as "order" from "carts" where "id" = ?`, [id])).toEqual([
      { status: 'completed', order: order.id },
    ]);
  });

  describe('a quote request made from the same cart', () => {
    const convert = () =>
      h.app.inject({ method: 'POST', url: '/api/v1/cart/convert-to-quote-request', cookies: { b2b_session: 'stub-customer-session' }, payload: {} });
    const refusal = (res: Awaited<ReturnType<typeof convert>>) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;
    const quotes = async () => Number((await sql<{ n: string }>(`select count(*) as "n" from "quote_requests" where "customer_account_id" = ?`, [TEST_CUSTOMER_ID]))[0]!.n);

    it('is refused when the order was placed first, and there is no quote request', async () => {
      const before = await quotes();
      let converting: ReturnType<typeof convert> | undefined;
      whilePaying = async () => {
        converting = convert();
        void converting.then(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      };
      await expect(place()).resolves.toMatchObject({ id: expect.any(String) as string });
      const res = await converting!;
      expect(res.statusCode, res.body).toBe(409);
      expect(refusal(res)).toMatchObject({ code: 'VERSION_CONFLICT', details: { code: 'cart_ordered' } });
      expect(await quotes()).toBe(before);
    });

    it('stops the order when it was made first', async () => {
      const [orders, before] = [await ordersPlaced(), await quotes()];
      meanwhile = async () => expect((await convert()).statusCode).toBe(200);
      await expect(place()).rejects.toMatchObject(changed);
      expect(started).toEqual([]);
      expect(await ordersPlaced()).toBe(orders);
      expect(await quotes()).toBe(before + 1);
    });

    it('is made once when it is asked for twice at the same time', async () => {
      const before = await quotes();
      const { id } = await openCart();
      let both: Promise<Array<Awaited<ReturnType<typeof convert>>>> | undefined;
      await h.em().fork().transactional(async (holder) => {
        await holder.execute(`select "id" from "carts" where "id" = ? for update`, [id]);
        both = Promise.all([convert(), convert()]);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      });
      const answers = await both!;
      expect(answers.map((res) => res.statusCode)).toEqual([200, 200]);
      const ids = answers.map((res) => (res.json() as { data: { quoteRequestId: string } }).data.quoteRequestId);
      expect(ids[0]).toBe(ids[1]);
      expect(await quotes()).toBe(before + 1);
    });

    it('is refused for a cart that was abandoned meanwhile', async () => {
      const before = await quotes();
      const { id } = await openCart();
      let converting: ReturnType<typeof convert> | undefined;
      await h.em().fork().transactional(async (holder) => {
        await holder.execute(`update "carts" set "status" = 'abandoned' where "id" = ?`, [id]);
        converting = convert();
        void converting.then(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      });
      const res = await converting!;
      expect(res.statusCode, res.body).toBe(409);
      expect(refusal(res)).toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(await quotes()).toBe(before);
      expect(await sql(`select "status" from "carts" where "id" = ?`, [id])).toEqual([{ status: 'abandoned' }]);
    });

    it('is made for every one of more carts at once than the pool has connections', async () => {
      const before = await quotes();
      const count = (await connectionPool(h.em())).max + 2;
      const ids = Array.from({ length: count }, () => randomUUID());
      for (const id of ids) {
        await sql(
          `insert into "carts" ("id", "anonymous_cart_token", "sales_channel_id", "status", "approval_status", "last_activity_at", "version", "created_at", "updated_at")
           values (?, ?, ?, 'active', 'not_required', now(), 1, now(), now())`,
          [id, `convert-${id}`, channelId],
        );
        await sql(
          `insert into "cart_items" select (jsonb_populate_record(i, jsonb_build_object('id', gen_random_uuid(), 'cart_id', ?::uuid))).* from "cart_items" i where i."cart_id" = ?`,
          [id, (await openCart()).id],
        );
      }
      const service = new CartConversionService(
        h.em,
        carts(),
        h.container.resolve<RfqCustomerPort>('rfqService'),
        h.container.resolve<QuoteRequestReadPort>('quoteRequestReadPort'),
        h.container.resolve<CatalogProductReadPort>('catalogProductReadPort'),
        h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort'),
      );
      const rows = await h.em().fork().find(Cart, { id: { $in: ids } });
      const made = await Promise.all(
        rows.map((cart) =>
          service.convertToQuoteRequest(cart, { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID }),
        ),
      );
      expect(new Set(made.map((one) => one.quoteRequestId)).size).toBe(count);
      expect(await quotes()).toBe(before + count);
    });

    it('leaves the cart open with its lines when the quote request fails', async () => {
      const [before, cart] = [await quotes(), await openCart()];
      const failing = vi
        .spyOn(h.container.resolve<RfqCustomerPort>('rfqService'), 'createForCustomer')
        .mockRejectedValue(new Error('no quote request'));
      try {
        expect((await convert()).statusCode).toBe(500);
        expect(failing).toHaveBeenCalledTimes(1);
      } finally {
        failing.mockRestore();
      }
      expect(await quotes()).toBe(before);
      expect(await openCarts()).toEqual([cart]);
    });
  });
});
