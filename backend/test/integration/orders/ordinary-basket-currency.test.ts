import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import type { PaymentPlacementApplyPort } from '@endora-commerce/mod-orders/ports';
import { Cart, CartItem, DeliveryMethod, Order, StockLevel } from '../../helpers/package-entities.js';
import { seedProbeChannelAssortment, type ChannelAssortment } from '../../helpers/channel-assortment-fixture.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedBasePriceSql } from '../../helpers/price-book-sql.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

const BUYER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const METHODS = { deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID };
const PLACEMENT = {
  ...METHODS,
  billingAddressId: SEED_ADDRESS_BILLING_ID,
  deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
};

/** Issue #2151: real-API currency invariants for ordinary baskets. */
describe('ordinary basket currency consistency (#2151)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let eurChannel: ChannelAssortment;
  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const methodCurrency = (currency: string) =>
    sql('update delivery_methods set currency = ? where id = ?', [currency, SEED_DELIVERY_METHOD_ID]);
  const place = () => h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: BUYER, payload: PLACEMENT });
  const preview = () => h.app.inject({ method: 'POST', url: '/api/v1/orders/preview-total', cookies: BUYER, payload: METHODS });

  async function ordinaryBasket() {
    const added = await h.app.inject({
      method: 'POST', url: '/api/v1/cart/items', cookies: BUYER,
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 2 },
    });
    expect(added.statusCode, added.body).toBeLessThan(300);
    const cart = await h.em().fork().findOneOrFail(Cart, {
      customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId, status: 'active',
    });
    const items = await h.em().fork().find(CartItem, { cartId: cart.id });
    expect(cart.sourceQuoteRequestId ?? null).toBeNull();
    expect(items).toHaveLength(1);
    expect(items.map((item) => item.currency)).toEqual(['PLN']);
    expect(items.every((item) => item.quoteRequestId == null)).toBe(true);
    return { cart, items };
  }

  async function state(cartId: string) {
    return {
      cart: await sql('select * from carts where id = ?', [cartId]),
      items: await sql('select * from cart_items where cart_id = ? order by id', [cartId]),
      orders: await sql('select id from orders order by id'),
      payments: await sql('select id from payments order by id'),
      stock: await sql('select id, reserved from stock_levels where product_id = ? order by id', [SEED_PRODUCT_101_ID]),
    };
  }

  function financialSpies() {
    const cradle = h.container.cradle as unknown as {
      inventoryReservationApplyPort: InventoryReservationApplyPort;
      paymentPlacementApplyPort: PaymentPlacementApplyPort;
    };
    return {
      reserve: vi.spyOn(cradle.inventoryReservationApplyPort, 'reserveForPlacement'),
      payment: vi.spyOn(cradle.paymentPlacementApplyPort, 'openForOrder'),
    };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    eurChannel = await seedProbeChannelAssortment(h.em(), 'order-currency', { currency: 'EUR' });
    await seedBasePriceSql(h.em(), eurChannel.soldHereId, '12.34', 'EUR');
    const seeded = await h.em().findOneOrFail(StockLevel, { productId: SEED_PRODUCT_101_ID });
    await h.em().persist(h.em().create(StockLevel, { productId: eurChannel.soldHereId, warehouseId: seeded.warehouseId, onHand: 100, reserved: 0 })).flush();
    await sql(`insert into warehouse_channel_assignments (id, warehouse_id, sales_channel_id, is_default, sort_order, created_at)
      select gen_random_uuid(), warehouse_id, ?, true, 0, now() from warehouse_channel_assignments where sales_channel_id = ? and is_default`, [eurChannel.id, channelId]);
  }, 60_000);
  beforeEach(async () => {
    // End only this fixture buyer's active baskets; a failed assertion must not contaminate the next case.
    await sql("update carts set status = 'completed' where customer_account_id = ? and status = 'active'", [TEST_CUSTOMER_ID]);
    await methodCurrency('PLN');
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    if (h) {
      await methodCurrency('PLN');
      await teardownBackendServer(h);
    }
  });

  it('refuses an ordinary PLN basket with EUR delivery before financial writes and preserves the basket', async () => {
    const { cart } = await ordinaryBasket();
    await methodCurrency('EUR');
    const method = await sql('select currency, cost from delivery_methods where id = ?', [SEED_DELIVERY_METHOD_ID]);
    expect(method).toHaveLength(1);
    expect(method[0]!.currency).toBe('EUR');
    const before = await state(cart.id);
    const spies = financialSpies();
    const quoted = await preview();
    const placed = await place();
    const after = await state(cart.id);
    expect.soft(quoted.statusCode, quoted.body).toBe(409);
    expect.soft(placed.statusCode, placed.body).toBe(409);
    expect.soft(placed.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH', details: { lineCurrencies: ['PLN'] } } });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(after).toEqual(before);
  });

  it('places a compatible ordinary basket with the previewed amounts and currency', async () => {
    const { items } = await ordinaryBasket();
    const quoted = await preview();
    expect(quoted.statusCode, quoted.body).toBe(200);
    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
    const order = await h.em().fork().findOneOrFail(Order, { id: placed.json().data.id }, { filters: false });
    expect(order.currency).toBe('PLN');
    expect(quoted.json().data.currency).toBe(order.currency);
    expect(Number(order.subtotal)).toBe(Number(items[0]!.unitPrice) * 2);
    expect(Number(order.total)).toBe(quoted.json().data.total);
  });

  async function eurBasket() {
    const added = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', cookies: BUYER,
      headers: { 'x-sales-channel': eurChannel.code },
      payload: { productId: eurChannel.soldHereId, quantity: 2 } });
    expect(added.statusCode, added.body).toBeLessThan(300);
    const cart = await h.em().fork().findOneOrFail(Cart, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: eurChannel.id, status: 'active' });
    const items = await h.em().fork().find(CartItem, { cartId: cart.id });
    expect(items.map((item) => item.currency)).toEqual(['EUR']);
    expect(cart.sourceQuoteRequestId ?? null).toBeNull();
    expect(items.every((item) => item.quoteRequestId == null)).toBe(true);
    return cart;
  }

  const onEurChannel = (url: string, method: 'GET' | 'POST', payload?: object) =>
    h.app.inject({ method, url, cookies: BUYER, headers: { 'x-sales-channel': eurChannel.code }, ...(payload ? { payload } : {}) });

  it('refuses an ordinary EUR basket with a directly submitted PLN delivery method before reservations', async () => {
    const cart = await eurBasket();
    const before = await state(cart.id);
    const spies = financialSpies();
    const res = await onEurChannel('/api/v1/orders', 'POST', PLACEMENT);
    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH', details: { lineCurrencies: ['EUR'] } } });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(await state(cart.id)).toEqual(before);
  });

  it('previews and places an ordinary EUR basket with EUR delivery without relabelling totals', async () => {
    await eurBasket();
    await methodCurrency('EUR');
    const quoted = await onEurChannel('/api/v1/orders/preview-total', 'POST', METHODS);
    expect(quoted.statusCode, quoted.body).toBe(200);
    const placed = await onEurChannel('/api/v1/orders', 'POST', PLACEMENT);
    expect(placed.statusCode, placed.body).toBe(201);
    const order = await h.em().fork().findOneOrFail(Order, { id: placed.json().data.id }, { filters: false });
    expect(order.currency).toBe('EUR');
    expect(Number(order.subtotal)).toBe(24.68);
    expect(quoted.json().data).toMatchObject({ currency: 'EUR', subtotal: 24.68, total: Number(order.total) });
  });

  it('offers a globally available compatible delivery method but excludes an incompatible one on the EUR basket', async () => {
    await eurBasket();
    const before = await onEurChannel('/api/v1/delivery-methods', 'GET');
    expect(before.statusCode, before.body).toBe(200);
    expect.soft(before.json().data).toHaveLength(0);
    expect.soft(before.json().data.map((method: { id: string }) => method.id)).not.toContain(SEED_DELIVERY_METHOD_ID);
    await methodCurrency('EUR');
    const compatible = await onEurChannel('/api/v1/delivery-methods', 'GET');
    expect(compatible.statusCode, compatible.body).toBe(200);
    expect(compatible.json().data.map((method: { id: string }) => method.id)).toContain(SEED_DELIVERY_METHOD_ID);
  });

  it('refuses the customer checkout preview for an incompatible delivery currency without writes', async () => {
    const { cart } = await ordinaryBasket();
    await methodCurrency('EUR');
    const before = await state(cart.id);
    const res = await preview();
    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
    expect(await state(cart.id)).toEqual(before);
  });

  async function mixedBasket() {
    const { cart, items } = await ordinaryBasket();
    // Deliberately persisted inconsistent state, not a claim that ordinary API pricing creates mixed lines.
    const em = h.em().fork();
    await em.persist(em.create(CartItem, {
      cartId: cart.id, productId: SEED_PRODUCT_101_ID, quantity: 1,
      unitPrice: items[0]!.unitPrice, currency: 'EUR',
    })).flush();
    expect((await em.find(CartItem, { cartId: cart.id })).map((item) => item.currency).sort()).toEqual(['EUR', 'PLN']);
    return cart;
  }

  it('refuses mixed-currency preview rather than adding PLN and EUR amounts', async () => {
    const cart = await mixedBasket();
    const before = await state(cart.id);
    const res = await preview();
    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH', details: { orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'] } } });
    expect(await state(cart.id)).toEqual(before);
  });

  it('preserves price-drift rejection for a homogeneous basket with a stale unit price', async () => {
    const { items } = await ordinaryBasket();
    await sql('update cart_items set unit_price = ? where id = ?', ['1.0000', items[0]!.id]);
    const spies = financialSpies();
    const res = await place();
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'CART_PRICE_CHANGED' } });
    expect(spies.reserve).not.toHaveBeenCalled();
    expect(spies.payment).not.toHaveBeenCalled();
  });

  it('reports a mixed-currency basket as a currency mismatch at placement before financial side effects', async () => {
    const cart = await mixedBasket();
    const before = await state(cart.id);
    const spies = financialSpies();
    const res = await place();
    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH', details: { orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'] } } });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(await state(cart.id)).toEqual(before);
  });

  it('retains active-status and channel restrictions when filtering delivery methods', async () => {
    await eurBasket();
    await methodCurrency('EUR');
    const offered = () => onEurChannel('/api/v1/delivery-methods', 'GET');
    expect((await offered()).json().data.map((method: { id: string }) => method.id)).toContain(SEED_DELIVERY_METHOD_ID);
    await sql("update delivery_methods set status = 'inactive' where id = ?", [SEED_DELIVERY_METHOD_ID]);
    try {
      expect((await offered()).json().data.map((method: { id: string }) => method.id)).not.toContain(SEED_DELIVERY_METHOD_ID);
    } finally {
      await sql("update delivery_methods set status = 'active' where id = ?", [SEED_DELIVERY_METHOD_ID]);
    }
    await sql('insert into sales_channel_delivery_methods (sales_channel_id, delivery_method_id) values (?, ?) on conflict do nothing', [channelId, SEED_DELIVERY_METHOD_ID]);
    try {
      expect((await offered()).json().data.map((method: { id: string }) => method.id)).not.toContain(SEED_DELIVERY_METHOD_ID);
    } finally {
      await sql('delete from sales_channel_delivery_methods where sales_channel_id = ? and delivery_method_id = ?', [channelId, SEED_DELIVERY_METHOD_ID]);
    }
  });

  it('keeps organization allow-list restrictions on otherwise currency-compatible methods', async () => {
    await eurBasket();
    await methodCurrency('EUR');
    const em = h.em().fork();
    const other = em.create(DeliveryMethod, {
      code: `currency_probe_${Date.now()}`, name: { 'en-US': 'Other pickup' },
      currency: 'EUR', cost: '0.00', adapter: 'personal_pickup',
    });
    await em.persist(other).flush();
    const offered = () => onEurChannel('/api/v1/delivery-methods', 'GET');
    try {
      expect((await offered()).json().data.map((method: { id: string }) => method.id)).toContain(SEED_DELIVERY_METHOD_ID);
      await sql('insert into organization_delivery_methods (organization_id, delivery_method_id) values (?, ?)', [TEST_ORGANIZATION_ID, other.id]);
      const restricted = await offered();
      expect(restricted.statusCode, restricted.body).toBe(200);
      expect(restricted.json().data.map((method: { id: string }) => method.id)).toContain(other.id);
      expect(restricted.json().data.map((method: { id: string }) => method.id)).not.toContain(SEED_DELIVERY_METHOD_ID);
    } finally {
      await sql('delete from organization_delivery_methods where organization_id = ? and delivery_method_id = ?', [TEST_ORGANIZATION_ID, other.id]);
      await em.remove(other).flush();
    }
  });

  it('does not offer a delivery method for a mixed-currency basket by arbitrarily using its first line', async () => {
    await mixedBasket();
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/delivery-methods', cookies: BUYER });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toHaveLength(0);
  });

  it('handles an empty basket without manufacturing a line currency', async () => {
    const active = await sql("select id from carts where customer_account_id = ? and sales_channel_id = ? and status = 'active'", [TEST_CUSTOMER_ID, channelId]);
    expect(active).toHaveLength(0);
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/delivery-methods', cookies: BUYER });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.map((method: { id: string }) => method.id)).toContain(SEED_DELIVERY_METHOD_ID);
    await methodCurrency('EUR');
    const incompatible = await h.app.inject({ method: 'GET', url: '/api/v1/delivery-methods', cookies: BUYER });
    expect(incompatible.statusCode, incompatible.body).toBe(200);
    expect(incompatible.json().data.map((method: { id: string }) => method.id)).not.toContain(SEED_DELIVERY_METHOD_ID);
  });

  it('refuses incompatible admin preview and creation instead of previewing another currency price book', async () => {
    // Both currencies are offered, but normal basket pricing still uses the PLN default.
    const original = await sql('select currencies from sales_channels where id = ?', [channelId]);
    expect(original).toHaveLength(1);
    const originalCurrencies = original[0]!.currencies;
    await sql('update sales_channels set currencies = ?::jsonb where id = ?', [JSON.stringify(['PLN', 'EUR']), channelId]);
    try {
      await seedBasePriceSql(h.em(), SEED_PRODUCT_101_ID, '123.45', 'EUR');
      await methodCurrency('EUR');
      const input = { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2 }], ...METHODS };
      const noDelivery = await h.app.inject({ method: 'POST', url: '/api/v1/admin/orders/preview', cookies: ADMIN,
        payload: { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId, items: input.items } });
      expect(noDelivery.statusCode, noDelivery.body).toBe(200);
      expect(noDelivery.json().data.lines[0]).toMatchObject({ currency: 'PLN', unitPrice: '19.9900' });
      await methodCurrency('PLN');
      const compatible = await h.app.inject({ method: 'POST', url: '/api/v1/admin/orders/preview', cookies: ADMIN, payload: input });
      expect(compatible.statusCode, compatible.body).toBe(200);
      expect(compatible.json().data.lines[0]).toMatchObject({ currency: 'PLN', unitPrice: '19.9900' });
      await methodCurrency('EUR');
      const quoted = await h.app.inject({ method: 'POST', url: '/api/v1/admin/orders/preview', cookies: ADMIN, payload: input });
      const placed = await h.app.inject({ method: 'POST', url: '/api/v1/admin/orders', cookies: ADMIN, payload: { ...input, ...PLACEMENT } });
      expect.soft(quoted.statusCode, quoted.body).toBe(409);
      expect.soft(quoted.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
      expect.soft(placed.statusCode, placed.body).toBe(409);
      expect.soft(placed.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
    } finally {
      await sql('update sales_channels set currencies = ?::jsonb where id = ?', [JSON.stringify(originalCurrencies), channelId]);
    }
  });

  it('refuses mismatched currencies even when the line price and delivery cost are zero', async () => {
    const oldPrice = await sql(`select amount from price_list_matrix_entries where product_id = ? and price_list_id =
      (select id from price_lists where currency_code = 'PLN' and is_system = true) and variant_id is null`, [SEED_PRODUCT_101_ID]);
    await seedBasePriceSql(h.em(), SEED_PRODUCT_101_ID, '0.00');
    try {
      const { items } = await ordinaryBasket();
      expect(Number(items[0]!.unitPrice)).toBe(0);
      await methodCurrency('EUR');
      const res = await place();
      expect.soft(res.statusCode, res.body).toBe(409);
      expect.soft(res.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
    } finally {
      if (oldPrice[0]) await seedBasePriceSql(h.em(), SEED_PRODUCT_101_ID, oldPrice[0].amount);
    }
  });
});
