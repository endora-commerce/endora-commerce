import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { StockLevel } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { TEST_CUSTOMER_ID, TEST_CUSTOMER_RFQ_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #3558 — a product sold in variants is ordered as one of them. Every way into a basket or an
 * order refuses it without a variant, and refuses a variant that is another product's or was deleted.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
/** Sold in variants for the length of this file; the other product stays simple. */
const SHIRT = SEED_PRODUCT_102_ID;
const SIMPLE = SEED_PRODUCT_101_ID;

const ONE_CLICK_ENABLED = 'quick_order.one_click_buy_enabled';

const SENTENCE = {
  en: /sold in variants/i,
  pl: /wariant/i,
} as const;

describe('a line names the variant it orders (issue #3558)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let typeBefore: string;
  const red = randomUUID();
  const blue = randomUUID();
  const ofAnother = randomUUID();

  const sql = async <T>(statement: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(statement, params)) as T[];
  const setType = (type: string) => sql(`update "products" set "type" = ? where "id" = ?`, [type, SHIRT]);
  const addVariant = (id: string, productId: string) =>
    sql(
      `insert into "product_variants" ("id", "parent_product_id", "sku", "created_at", "updated_at") values (?, ?, ?, now(), now())`,
      [id, productId, `V-${id.slice(0, 8)}`],
    );
  const removeVariant = (id: string) => sql(`delete from "product_variants" where "id" = ?`, [id]);

  const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, language: 'en' | 'pl' = 'en') =>
    h.app.inject({
      method,
      url,
      cookies: url.startsWith('/api/v1/admin') ? ADMIN : CUSTOMER,
      headers: { 'accept-language': language },
      ...(payload ? { payload } : {}),
    });
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; message: string; details?: unknown } }).error;

  const basket = async () => {
    const res = await call('GET', '/api/v1/cart');
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { items: Array<{ productId: string; variantId: string | null; unavailableReason?: string | null }> } }).data.items;
  };

  const checkout = {
    deliveryMethodId: SEED_DELIVERY_METHOD_ID,
    paymentMethodId: SEED_PAYMENT_METHOD_ID,
    deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
    billingAddressId: SEED_ADDRESS_BILLING_ID,
  };
  const ordersCount = async () => Number((await sql<{ n: string }>(`select count(*) as n from "orders"`))[0]!.n);

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    typeBefore = (await sql<{ type: string }>(`select "type" from "products" where "id" = ?`, [SHIRT]))[0]!.type;
    // The seed stocks one product; the reorder's first order needs the other one too.
    const em = h.em();
    em.create(StockLevel, { productId: SHIRT, warehouseId: '00000000-0000-4000-8000-00000000d017', onHand: 100, reserved: 0 });
    await em.flush();
    await topUpStock(em, [SIMPLE, SHIRT]);
  }, 60_000);

  beforeEach(async () => {
    await sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
    await sql(`delete from "product_variants" where "id" in (?, ?, ?)`, [red, blue, ofAnother]);
    await setType('configurable');
    await addVariant(red, SHIRT);
    await addVariant(ofAnother, SIMPLE);
  });

  afterAll(async () => {
    await sql(`delete from "product_variants" where "id" in (?, ?, ?)`, [red, blue, ofAnother]);
    await setType(typeBefore);
    await teardownBackendServer(h);
  });

  it.each(['en', 'pl'] as const)('the basket refuses the product without a variant, in the buyer’s language (%s)', async (language) => {
    const res = await call('POST', '/api/v1/cart/items', { productId: SHIRT, quantity: 1 }, language);
    expect(res.statusCode, res.body).toBe(422);
    expect(errorOf(res)).toMatchObject({ code: 'PRODUCT_VARIANT_REQUIRED', details: { productId: SHIRT } });
    expect(errorOf(res).message).toMatch(SENTENCE[language]);
    expect(await basket()).toEqual([]);
  });

  it('the basket refuses another product’s variant and an unknown one, and takes the product’s own', async () => {
    for (const variantId of [ofAnother, randomUUID()]) {
      const res = await call('POST', '/api/v1/cart/items', { productId: SHIRT, variantId, quantity: 1 });
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res)).toMatchObject({ code: 'PRODUCT_VARIANT_NOT_FOUND', details: { variantId } });
    }
    const own = await call('POST', '/api/v1/cart/items', { productId: SHIRT, variantId: red, quantity: 1 });
    expect(own.statusCode, own.body).toBe(200);
    expect(await basket()).toMatchObject([{ productId: SHIRT, variantId: red }]);
  });

  it('a variant stored with values its product does not allow is still sold and priced (issue #3579)', async () => {
    await sql(`update "product_variants" set "variant_attribute_values" = '{"no_such_axis":"x"}'::jsonb where "id" = ?`, [red]);
    const added = await call('POST', '/api/v1/cart/items', { productId: SHIRT, variantId: red, quantity: 1 });
    expect(added.statusCode, added.body).toBe(200);
    const placed = await call('POST', '/api/v1/orders', checkout);
    expect(placed.statusCode, placed.body).toBe(201);

    const read = await call('GET', `/api/v1/admin/price-books/base-prices?productId=${SHIRT}`);
    const { product } = (read.json() as { data: { byCurrency: Record<string, { product: unknown[] }> } }).data.byCurrency['PLN']!;
    const price = (row: object | null) =>
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/price-books/base-prices/${SHIRT}`,
        cookies: ADMIN,
        payload: { byCurrency: { PLN: { product, variants: { [red]: row } } } },
      });
    const priced = await price({ type: 'amount', amount: '5' });
    expect(priced.statusCode, priced.body).toBe(200);
    expect(priced.json()).toMatchObject({ data: { byCurrency: { PLN: { variants: { [red]: { type: 'amount' } } } } } });
    expect((await price(null)).statusCode).toBe(200);
  });

  it('a product whose variants were all deleted is not for sale, by any variant or none', async () => {
    await removeVariant(red);
    expect(errorOf(await call('POST', '/api/v1/cart/items', { productId: SHIRT, quantity: 1 })).code).toBe('PRODUCT_VARIANT_REQUIRED');
    expect(errorOf(await call('POST', '/api/v1/cart/items', { productId: SHIRT, variantId: red, quantity: 1 })).code).toBe('PRODUCT_VARIANT_NOT_FOUND');
  });

  it('quick order adds the other lines and reports the one without a variant', async () => {
    const res = await call('POST', '/api/v1/quick-order/build', {
      target: 'cart',
      items: [
        { productId: SHIRT, quantity: 1 },
        { productId: SIMPLE, quantity: 1 },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: { rejected: unknown[] } }).data.rejected).toMatchObject([{ index: 0, code: 'PRODUCT_VARIANT_REQUIRED' }]);
    expect((await basket()).map((line) => line.productId)).toEqual([SIMPLE]);
  });

  it('quick order to a quote request reports the line without a variant', async () => {
    const res = await call('POST', '/api/v1/quick-order/build', { target: 'quote_request', items: [{ productId: SHIRT, quantity: 1 }] });
    expect(res.statusCode, res.body).toBe(422);
    expect(errorOf(res).code).toBe('PRODUCT_VARIANT_REQUIRED');
  });

  it('one-click buy refuses it and places nothing', async () => {
    const [channel] = await sql<{ code: string }>(`select "code" from "sales_channels" where "id" = ?`, [channelId]);
    await h.settings.adminService.setValueForSubset(ONE_CLICK_ENABLED, [channel!.code], true, null, { actorAdminUserId: null });
    await h.settings.cache.invalidate(ONE_CLICK_ENABLED);
    const saved = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/quick-order/preferences',
      cookies: CUSTOMER,
      payload: {
        scope: 'customer',
        scopeId: TEST_CUSTOMER_ID,
        defaultPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        defaultDeliveryMethodId: SEED_DELIVERY_METHOD_ID,
        defaultBillingAddressId: SEED_ADDRESS_BILLING_ID,
        defaultShippingAddressId: SEED_ADDRESS_DELIVERY_ID,
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const before = await ordersCount();
    const res = await call('POST', '/api/v1/quick-order/one-click', { productId: SHIRT, quantity: 1 });
    expect(res.statusCode, res.body).toBe(422);
    expect(errorOf(res).code).toBe('PRODUCT_VARIANT_REQUIRED');
    expect(await ordersCount()).toBe(before);
  });

  describe('an integration names a line by its SKU', () => {
    let token: string;
    const skuOf = (variantId: string) => `V-${variantId.slice(0, 8)}`;
    const productSku = async () => (await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SHIRT]))[0]!.sku;
    const send = (url: string, payload: Record<string, unknown>) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/external${url}`,
        headers: { authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() },
        payload,
      });
    const order = (...lines: Array<{ sku: string; quantity: number }>) => send('/orders', { lines, ...checkout });
    type Placed = { data: { items: Array<{ productId: string; variantId: string | null; quantity: number; unitPrice: number }> } };

    beforeAll(async () => {
      const key = await call('POST', '/api/v1/admin/api-keys', {
        name: 'Variant intake',
        scopes: ['orders:read', 'orders:write', 'catalog:read'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: channelId, customerAccountId: TEST_CUSTOMER_ID },
      });
      expect(key.statusCode, key.body).toBe(201);
      token = (key.json() as { data: { bearerToken: string } }).data.bearerToken;
    });

    it('a variant’s SKU orders that variant, at the price the prices endpoint answered for it', async () => {
      await addVariant(blue, SHIRT);
      const prices = await send('/catalog/prices', { lines: [{ sku: skuOf(blue), quantity: 2 }] });
      expect(prices.statusCode, prices.body).toBe(200);
      const [quoted] = (prices.json() as { data: Array<{ price: { amount: string } | null }> }).data;
      const res = await order({ sku: skuOf(blue), quantity: 2 }, { sku: (await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SIMPLE]))[0]!.sku, quantity: 1 });
      expect(res.statusCode, res.body).toBe(201);
      const { items } = (res.json() as Placed).data;
      expect(items.find((item) => item.productId === SHIRT)).toMatchObject({ variantId: blue, quantity: 2, unitPrice: Number(quoted!.price!.amount) });
      expect(items.find((item) => item.productId === SIMPLE)).toMatchObject({ variantId: null, quantity: 1 });
    });

    it('the product’s SKU is refused with several variants, and names the only one', async () => {
      const sku = await productSku();
      await addVariant(blue, SHIRT);
      const before = await ordersCount();
      const several = await order({ sku, quantity: 1 });
      expect(several.statusCode, several.body).toBe(422);
      expect(errorOf(several).code).toBe('PRODUCT_VARIANT_REQUIRED');
      expect(await ordersCount()).toBe(before);
      await removeVariant(blue);
      const only = await order({ sku, quantity: 1 });
      expect(only.statusCode, only.body).toBe(201);
      expect((only.json() as Placed).data.items).toMatchObject([{ productId: SHIRT, variantId: red }]);
    });

    it('a deleted variant’s SKU is an unknown one, for the order and for the price', async () => {
      await removeVariant(red);
      const res = await order({ sku: skuOf(red), quantity: 1 });
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res)).toMatchObject({ code: 'ORDER_INTAKE_LINES_REFUSED', details: [{ issue: 'SKU_NOT_IN_ASSORTMENT', sku: skuOf(red) }] });
      const prices = await send('/catalog/prices', { lines: [{ sku: skuOf(red), quantity: 1 }] });
      expect((prices.json() as { data: unknown[] }).data).toMatchObject([{ price: null, reason: 'sku_not_in_assortment' }]);
    });
  });

  it('the members of a set go into the basket together or not at all', async () => {
    const add = (...lines: unknown[]) => call('POST', '/api/v1/cart/items/batch', { lines });
    const half = await add({ productId: SIMPLE, quantity: 1 }, { productId: SHIRT, variantId: blue, quantity: 1 });
    expect(half.statusCode, half.body).toBe(422);
    expect(errorOf(half).code).toBe('PRODUCT_VARIANT_NOT_FOUND');
    expect(await basket()).toEqual([]);
    const whole = await add({ productId: SIMPLE, quantity: 1 }, { productId: SHIRT, variantId: red, quantity: 2 });
    expect(whole.statusCode, whole.body).toBe(200);
    expect((await basket()).map((line) => line.variantId).sort()).toEqual([red, null].sort());
  });

  it('a visitor’s first set starts one basket and gives them its cookie', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items/batch',
      payload: { lines: [{ productId: SIMPLE, quantity: 1 }, { productId: SHIRT, variantId: red, quantity: 1 }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.cookies.map((cookie) => cookie.name)).toContain('b2b_cart_anon');
    expect((res.json() as { data: { itemCount: number } }).data.itemCount).toBe(2);
  });

  it('a shopping list adds the other lines and says why it left this one out', async () => {
    const list = await call('POST', '/api/v1/shopping-lists', { name: `Variants ${randomUUID().slice(0, 8)}` });
    const listId = (list.json() as { data: { id: string } }).data.id;
    // Stored while the product was still simple, as lists from before this rule are.
    await setType('simple');
    for (const productId of [SHIRT, SIMPLE]) {
      expect((await call('POST', `/api/v1/shopping-lists/${listId}/items`, { productId, quantity: 1 })).statusCode).toBeLessThan(300);
    }
    await setType('configurable');
    const res = await call('POST', `/api/v1/shopping-lists/${listId}/convert-to-cart`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: unknown }).data).toMatchObject({
      added: 1,
      skipped: [{ productId: SHIRT, reason: 'variant_required' }],
    });
    expect((await basket()).map((line) => line.productId)).toEqual([SIMPLE]);
  });

  describe('a basket line from before the rule', () => {
    beforeEach(async () => {
      await setType('simple');
      expect((await call('POST', '/api/v1/cart/items', { productId: SHIRT, quantity: 1 })).statusCode).toBe(200);
      await setType('configurable');
    });

    it('is shown with the reason, unchanged, and placement refuses it without writing an order', async () => {
      expect(await basket()).toMatchObject([{ productId: SHIRT, variantId: null, unavailableReason: 'variant_required' }]);
      await removeVariant(red);
      expect(await basket()).toMatchObject([{ variantId: null, unavailableReason: 'no_variants' }]);
      const before = await ordersCount();
      const placed = await call('POST', '/api/v1/orders', checkout);
      expect(placed.statusCode, placed.body).toBe(422);
      expect(errorOf(placed)).toMatchObject({ code: 'PRODUCT_VARIANT_REQUIRED', details: { productId: SHIRT } });
      expect(await ordersCount()).toBe(before);
      expect(await basket()).toHaveLength(1);
    });

    it('does not trap the basket: the buyer removes it and orders the rest', async () => {
      expect((await call('POST', '/api/v1/cart/items', { productId: SIMPLE, quantity: 1 })).statusCode).toBe(200);
      const res = await call('GET', '/api/v1/cart');
      const line = (res.json() as { data: { items: Array<{ id: string; productId: string }> } }).data.items.find((i) => i.productId === SHIRT)!;
      const removed = await h.app.inject({ method: 'DELETE', url: `/api/v1/cart/items/${line.id}`, cookies: CUSTOMER });
      expect(removed.statusCode, removed.body).toBeLessThan(300);
      const placed = await call('POST', '/api/v1/orders', checkout);
      expect(placed.statusCode, placed.body).toBe(201);
    });
  });

  it('a variant deleted while it lies in a basket is named as gone, and placement refuses it', async () => {
    expect((await call('POST', '/api/v1/cart/items', { productId: SHIRT, variantId: red, quantity: 1 })).statusCode).toBe(200);
    await addVariant(blue, SHIRT);
    await removeVariant(red);
    expect(await basket()).toMatchObject([{ variantId: red, unavailableReason: 'variant_unavailable' }]);
    const placed = await call('POST', '/api/v1/orders', checkout);
    expect(placed.statusCode, placed.body).toBe(422);
    expect(errorOf(placed)).toMatchObject({ code: 'PRODUCT_VARIANT_NOT_FOUND', details: { variantId: red } });
  });

  describe.each([
    { stock: 'shared', backorders: false },
    { stock: 'shared', backorders: true },
    { stock: 'per variant', backorders: false },
    { stock: 'per variant', backorders: true },
  ])('placement with $stock stock, backorders $backorders', ({ stock, backorders }) => {
    const ALLOW_NEGATIVE = 'inventory.allow_negative_stock';
    const allowBackorders = async (allowed: boolean) => {
      await sql(`update "products" set "manage_stock" = true, "backorder_enabled" = ? where "id" = ?`, [allowed, SHIRT]);
      await h.settings.adminService.setValueForAllChannels(ALLOW_NEGATIVE, allowed, null, { actorAdminUserId: null });
      await h.settings.cache.invalidate(ALLOW_NEGATIVE);
    };
    const reservations = async () =>
      sql(`select "variant_id", "on_hand", "reserved" from "stock_levels" where "product_id" = ? order by "variant_id" nulls first`, [SHIRT]);

    beforeEach(async () => {
      await allowBackorders(backorders);
      if (stock === 'per variant') {
        const written = await h.app.inject({
          method: 'PUT',
          url: '/api/v1/admin/inventory/levels',
          cookies: ADMIN,
          payload: { productId: SHIRT, variantId: red, warehouseId: '00000000-0000-4000-8000-00000000d017', onHand: 7 },
        });
        expect(written.statusCode, written.body).toBe(200);
      }
    });
    afterEach(async () => {
      await allowBackorders(false);
      await sql(`delete from "inventory_per_variant_products" where "product_id" = ?`, [SHIRT]);
      await sql(`update "stock_allocations" set "stock_level_id" = null where "stock_level_id" in (select "id" from "stock_levels" where "product_id" = ? and "variant_id" is not null)`, [SHIRT]);
      await sql(`delete from "stock_levels" where "product_id" = ? and "variant_id" is not null`, [SHIRT]);
    });

    const refused = async (code: string, variantId: string | null) => {
      const [product] = await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SHIRT]);
      const [orders, stockBefore] = [await ordersCount(), await reservations()];
      const placed = await call('POST', '/api/v1/orders', checkout);
      expect(placed.statusCode, placed.body).toBe(422);
      expect(errorOf(placed)).toMatchObject({ code, details: { productId: SHIRT, variantId } });
      expect(errorOf(placed).message).toContain(product!.sku);
      expect(await ordersCount()).toBe(orders);
      expect(await reservations()).toEqual(stockBefore);
    };

    it('refuses a line without a variant, and reserves nothing', async () => {
      await setType('simple');
      const added = await call('POST', '/api/v1/cart/items', { productId: SHIRT, quantity: 1 });
      expect(added.statusCode, added.body).toBe(200);
      await setType('configurable');
      await refused('PRODUCT_VARIANT_REQUIRED', null);
    });

    it('refuses a line whose variant was deleted, and reserves nothing', async () => {
      const added = await call('POST', '/api/v1/cart/items', { productId: SHIRT, variantId: red, quantity: 1 });
      expect(added.statusCode, added.body).toBe(200);
      await removeVariant(red);
      await refused('PRODUCT_VARIANT_NOT_FOUND', red);
    });
  });

  it('an administrator’s order is refused without a variant, and nothing is written', async () => {
    const before = await ordersCount();
    const body = (items: unknown[]) => ({ customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId, items, ...checkout });
    const missing = await call('POST', '/api/v1/admin/orders', body([{ productId: SHIRT, quantity: 1 }]));
    expect(missing.statusCode, missing.body).toBe(422);
    expect(errorOf(missing)).toMatchObject({ code: 'PRODUCT_VARIANT_REQUIRED', details: { productId: SHIRT } });
    const foreign = await call('POST', '/api/v1/admin/orders', body([{ productId: SHIRT, variantId: ofAnother, quantity: 1 }]));
    expect(foreign.statusCode, foreign.body).toBe(422);
    expect(errorOf(foreign).code).toBe('PRODUCT_VARIANT_NOT_FOUND');
    expect(await ordersCount()).toBe(before);
  });

  describe('an old order ordered again as a quote request', () => {
    const orderOf = async (...productIds: string[]): Promise<string> => {
      await setType('simple');
      for (const productId of productIds) {
        expect((await call('POST', '/api/v1/cart/items', { productId, quantity: 1 })).statusCode).toBe(200);
      }
      const placed = await call('POST', '/api/v1/orders', checkout);
      expect(placed.statusCode, placed.body).toBe(201);
      await setType('configurable');
      return (placed.json() as { data: { id: string } }).data.id;
    };
    const copied = (res: { json(): unknown }) =>
      (res.json() as { data: { quoteRequestId: string; unavailableItems: unknown[] } }).data;
    const linesOf = (quoteId: string) =>
      sql<{ product_id: string; variant_id: string | null }>(
        `select "product_id", "variant_id" from "quote_request_items" where "quote_request_id" = ? order by "position"`,
        [quoteId],
      );

    it('the buyer’s copy leaves the line out and says why', async () => {
      const res = await call('POST', `/api/v1/orders/${await orderOf(SHIRT, SIMPLE)}/clone-to-quote`, {});
      expect(res.statusCode, res.body).toBe(200);
      const { quoteRequestId, unavailableItems } = copied(res);
      expect(unavailableItems).toEqual([{ productId: SHIRT, variantId: null, reason: 'variant_required' }]);
      expect(await linesOf(quoteRequestId)).toEqual([{ product_id: SIMPLE, variant_id: null }]);
    });

    it('a buyer’s copy with no other line is refused and creates nothing', async () => {
      const orderId = await orderOf(SHIRT);
      const count = async () => (await sql<{ n: string }>(`select count(*) as n from "quote_requests"`))[0]!.n;
      const before = await count();
      const res = await call('POST', `/api/v1/orders/${orderId}/clone-to-quote`, {});
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res).code).toBe('PRODUCT_VARIANT_REQUIRED');
      expect(await count()).toBe(before);
    });

    it('the operator’s copy keeps the line, and waits for its variant', async () => {
      const res = await call('POST', `/api/v1/admin/orders/${await orderOf(SHIRT, SIMPLE)}/clone-to-quote`, {});
      expect(res.statusCode, res.body).toBe(200);
      const { quoteRequestId, unavailableItems } = copied(res);
      expect(unavailableItems).toEqual([]);
      expect((await linesOf(quoteRequestId)).map((line) => line.product_id).sort()).toEqual([SHIRT, SIMPLE].sort());
      const quote = await call('GET', `/api/v1/admin/quote-requests/${quoteRequestId}`);
      const items = (quote.json() as { data: { items: Array<{ productId: string; needsVariant?: boolean }> } }).data.items;
      expect(items.find((item) => item.productId === SHIRT)).toMatchObject({ needsVariant: true });
      expect(items.find((item) => item.productId === SIMPLE)).toMatchObject({ needsVariant: false });
    });
  });

  it('a basket line of a quote without its variant waits for the seller, at placement', async () => {
    await setType('simple');
    expect((await call('POST', '/api/v1/cart/items', { productId: SHIRT, quantity: 1 })).statusCode).toBe(200);
    const quoteRequestId = randomUUID();
    await sql(
      `update "cart_items" set "quote_request_id" = ? where "cart_id" in (select "id" from "carts" where "customer_account_id" = ? and "status" = 'active')`,
      [quoteRequestId, TEST_CUSTOMER_ID],
    );
    await setType('configurable');
    const before = await ordersCount();
    const placed = await call('POST', '/api/v1/orders', checkout);
    expect(placed.statusCode, placed.body).toBe(409);
    expect(errorOf(placed)).toMatchObject({ code: 'QUOTE_AWAITING_SELLER', details: { quoteRequestId } });
    expect(await ordersCount()).toBe(before);
  });

  it('signing in keeps a line without its variant, named as such, beside the visitor’s own', async () => {
    await setType('simple');
    const cookies = { b2b_cart_anon: `anon-3558-${randomUUID()}` };
    for (const productId of [SHIRT, SIMPLE]) {
      const added = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', cookies, payload: { productId, quantity: 1 } });
      expect(added.statusCode, added.body).toBe(200);
    }
    await setType('configurable');
    await sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_RFQ_ID]);
    const login = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      cookies,
      payload: { email: 'stub-customer-rfq@example.com', password: STUB_CUSTOMER_PASSWORD },
    });
    expect(login.statusCode, login.body).toBe(200);
    const merged = await sql<{ product_id: string; variant_id: string | null }>(
      `select i."product_id", i."variant_id" from "cart_items" i join "carts" c on c."id" = i."cart_id"
        where c."customer_account_id" = ? and c."status" = 'active'`,
      [TEST_CUSTOMER_RFQ_ID],
    );
    expect(merged.map((line) => line.product_id).sort()).toEqual([SHIRT, SIMPLE].sort());
    expect(merged.every((line) => line.variant_id === null)).toBe(true);
  });

  it('the quick-order search says which product needs a variant', async () => {
    const res = await call('GET', '/api/v1/quick-order/search?q=0&limit=50');
    expect(res.statusCode, res.body).toBe(200);
    const hits = (res.json() as { data: Array<{ productId: string; variantRequired: boolean }> }).data;
    expect(hits.find((hit) => hit.productId === SHIRT)).toMatchObject({ variantRequired: true });
    expect(hits.find((hit) => hit.productId === SIMPLE)).toMatchObject({ variantRequired: false });
  });

  it('a reorder of an old order leaves the line out and says why', async () => {
    await setType('simple');
    for (const productId of [SHIRT, SIMPLE]) {
      expect((await call('POST', '/api/v1/cart/items', { productId, quantity: 1 })).statusCode).toBe(200);
    }
    const placed = await call('POST', '/api/v1/orders', checkout);
    expect(placed.statusCode, placed.body).toBe(201);
    const orderId = (placed.json() as { data: { id: string } }).data.id;
    await setType('configurable');
    const res = await call('POST', `/api/v1/orders/${orderId}/reorder`, {});
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect((res.json() as { data: unknown }).data).toMatchObject({
      addedCount: 1,
      unavailableItems: [{ productId: SHIRT, variantId: null, reason: 'variant_required' }],
    });
    expect((await basket()).map((line) => line.productId)).toEqual([SIMPLE]);
  });
});
