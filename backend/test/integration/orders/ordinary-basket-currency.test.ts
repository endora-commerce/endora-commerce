import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import type { PaymentPlacementApplyPort } from '@endora-commerce/mod-orders/ports';
import { CartReadService } from '../../../../packages/modules/carts/dist/backend/services/cart-read-port.js';
import { Cart, CartItem, DeliveryMethod, Order, StockLevel, Tax } from '../../helpers/package-entities.js';
import { seedProbeChannelAssortment, type ChannelAssortment } from '../../helpers/channel-assortment-fixture.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { BASE_BOOK_ID, removeBasePriceSql, seedBasePriceSql } from '../../helpers/price-book-sql.js';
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

  async function state(cartId: string, productId = SEED_PRODUCT_101_ID) {
    return {
      cart: await sql('select * from carts where id = ?', [cartId]),
      items: await h.em().getConnection().execute<Array<{ id: string; quantity: number; unit_price: string; currency: string }>>(
        'select * from cart_items where cart_id = ? order by id', [cartId],
      ),
      orders: await sql('select id from orders order by id'),
      payments: await sql('select id from payments order by id'),
      stock: await sql('select id, reserved from stock_levels where product_id = ? order by id', [productId]),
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
    const em = h.em();
    await em.persist(em.create(Tax, {
      code: 'currency-preview-vat', name: 'Currency preview VAT', rate: '0.2300', productType: 'simple', priority: 1000,
    })).flush();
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

  it('placement refuses an ordinary PLN basket with EUR delivery before financial writes and preserves the basket', async () => {
    const { cart } = await ordinaryBasket();
    await methodCurrency('EUR');
    const method = await sql('select currency, cost from delivery_methods where id = ?', [SEED_DELIVERY_METHOD_ID]);
    expect(method).toHaveLength(1);
    expect(method[0]!.currency).toBe('EUR');
    const before = await state(cart.id);
    const spies = financialSpies();
    const placed = await place();
    const after = await state(cart.id);
    expect.soft(placed.statusCode, placed.body).toBe(409);
    expect.soft(placed.json().error).toMatchObject({ code: 'ORDER_CURRENCY_MISMATCH' });
    expect.soft(placed.json().error?.details).toEqual({
      orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR',
    });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(after).toEqual(before);
  });

  it.each(['preview', 'placement'] as const)('%s refuses incompatible delivery before price drift', async (endpoint) => {
    const { cart, items } = await ordinaryBasket();
    const line = items[0]!;
    expect(line.unitPrice).not.toBe('1.0000');
    await sql('update cart_items set unit_price = ? where id = ?', ['1.0000', line.id]);
    await methodCurrency('EUR');
    const before = await state(cart.id);
    expect(before.items).toMatchObject([{ id: line.id, unit_price: '1.0000', currency: 'PLN' }]);
    const spies = financialSpies();

    const res = await (endpoint === 'preview' ? preview() : place());

    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json(), res.body).toMatchObject({
      error: {
        code: 'ORDER_CURRENCY_MISMATCH',
        details: { orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR' },
      },
    });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(await state(cart.id)).toEqual(before);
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

  it.each(['preview', 'placement'] as const)('%s refuses an ordinary EUR basket with directly submitted PLN delivery', async (endpoint) => {
    const cart = await eurBasket();
    const before = await state(cart.id, eurChannel.soldHereId);
    const spies = financialSpies();
    const res = await (endpoint === 'preview'
      ? onEurChannel('/api/v1/orders/preview-total', 'POST', METHODS)
      : onEurChannel('/api/v1/orders', 'POST', PLACEMENT));
    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json().error).toMatchObject({ code: 'ORDER_CURRENCY_MISMATCH' });
    expect.soft(res.json().error?.details).toEqual({
      orderCurrency: 'EUR', lineCurrencies: ['EUR'], deliveryMethodCurrency: 'PLN',
    });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(await state(cart.id, eurChannel.soldHereId)).toEqual(before);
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
    const spies = financialSpies();
    const res = await preview();
    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json().error).toMatchObject({ code: 'ORDER_CURRENCY_MISMATCH' });
    expect.soft(res.json().error?.details).toEqual({
      orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR',
    });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(await state(cart.id)).toEqual(before);
  });

  async function mixedBasket() {
    const { cart, items } = await ordinaryBasket();
    // Deliberately persisted inconsistent state, not a claim that ordinary API pricing creates mixed lines.
    const em = h.em().fork();
    const expectedUnitPrice = items[0]!.unitPrice;
    const stale = em.create(CartItem, {
      cartId: cart.id, productId: SEED_PRODUCT_101_ID, quantity: 1,
      unitPrice: '7.8900', currency: 'EUR',
    });
    await em.persist(stale).flush();
    expect((await em.find(CartItem, { cartId: cart.id })).map((item) => item.currency).sort()).toEqual(['EUR', 'PLN']);
    return { cart, expectedUnitPrice, stale };
  }

  it('previews a stale mixed basket with compatible delivery without refreshing it', async () => {
    const { cart, expectedUnitPrice, stale } = await mixedBasket();
    expect(expectedUnitPrice).toBe('19.9900');
    await sql('update delivery_methods set cost = ? where id = ?', ['5.00', SEED_DELIVERY_METHOD_ID]);
    try {
      const before = await state(cart.id);
      expect(before.items).toContainEqual(expect.objectContaining({ id: stale.id, unit_price: '7.8900', currency: 'EUR' }));
      const spies = financialSpies();
      const res = await preview();
      expect.soft(spies.reserve).not.toHaveBeenCalled();
      expect.soft(spies.payment).not.toHaveBeenCalled();
      expect.soft(await state(cart.id)).toEqual(before);
      expect(res.statusCode, res.body).toBe(200);
      // 2 confirmed units + 1 freshly priced unit at 19.99 PLN each, and a delivery of 5.00
      // gross, 4.06 net; 23% VAT on both.
      // Dropping the stale line would give 39.98; relabelling 7.89 EUR would give 47.87.
      expect(res.json().data).toMatchObject({
        currency: 'PLN', subtotal: 59.97, taxTotal: 14.73, deliveryTotal: 5,
        paymentSurcharge: 0, discountTotal: 0, total: 78.76,
      });
    } finally {
      await sql('update delivery_methods set cost = ? where id = ?', ['0.00', SEED_DELIVERY_METHOD_ID]);
    }
  });

  async function stalePlnBasket() {
    const { cart, items } = await ordinaryBasket();
    const line = items[0]!;
    expect(line.unitPrice).not.toBe('1.0000');
    await sql('update cart_items set unit_price = ? where id = ?', ['1.0000', line.id]);
    return { cart, line };
  }

  function afterBasketRead(edit: () => Promise<unknown>) {
    const read = CartReadService.prototype.findActiveForCustomer;
    return vi.spyOn(CartReadService.prototype, 'findActiveForCustomer').mockImplementationOnce(async function (
      this: CartReadService, ctx,
    ) {
      const basket = await read.call(this, ctx);
      await edit();
      return basket;
    });
  }

  it('prices the preview snapshot when a concurrent quantity edit crosses a price tier', async () => {
    const { cart, line } = await stalePlnBasket();
    await sql(`insert into price_list_matrix_entries
      (id, price_list_id, product_id, min_quantity, price_type, amount, created_at, updated_at)
      values (gen_random_uuid(), ?, ?, 10, 'fixed', 8, now(), now())`, [BASE_BOOK_ID, line.productId]);
    try {
      const read = afterBasketRead(() => sql('update cart_items set quantity = ?, unit_price = ? where id = ?', [10, '9.0000', line.id]));
      const res = await preview();

      expect(read).toHaveBeenCalledOnce();
      expect((await state(cart.id)).items).toMatchObject([{ id: line.id, quantity: 10, unit_price: '9.0000' }]);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data).toMatchObject({ currency: 'PLN', subtotal: 39.98, total: 49.18 });
    } finally {
      await seedBasePriceSql(h.em(), line.productId, line.unitPrice);
    }
  });

  it('prices a stale snapshot line rather than treating its concurrent removal as confirmation', async () => {
    const { cart, stale } = await mixedBasket();
    const read = afterBasketRead(() => sql('delete from cart_items where id = ?', [stale.id]));
    const res = await preview();

    expect(read).toHaveBeenCalledOnce();
    expect((await state(cart.id)).items.map((item) => item.id)).not.toContain(stale.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ currency: 'PLN', subtotal: 59.97, total: 73.76 });
  });

  it('previews a homogeneous PLN basket with a stale unit price without refreshing it', async () => {
    const { cart } = await stalePlnBasket();
    const before = await state(cart.id);
    const spies = financialSpies();
    const res = await preview();
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(await state(cart.id)).toEqual(before);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({
      currency: 'PLN', subtotal: 39.98, taxTotal: 9.2, deliveryTotal: 0,
      paymentSurcharge: 0, discountTotal: 0, total: 49.18,
    });
  });

  it('refuses preview without totals when a still-available line loses its only price', async () => {
    const { cart, items } = await ordinaryBasket();
    const line = items[0]!;
    await removeBasePriceSql(h.em(), line.productId);
    try {
      const before = await state(cart.id);
      const spies = financialSpies();
      const res = await preview();

      expect.soft(spies.reserve).not.toHaveBeenCalled();
      expect.soft(spies.payment).not.toHaveBeenCalled();
      expect.soft(await state(cart.id)).toEqual(before);
      expect.soft(res.statusCode, res.body).toBe(422);
      expect.soft(res.json()).toMatchObject({
        error: { code: 'CART_PRODUCT_UNPRICED', details: { productId: line.productId } },
      });
      expect.soft(res.json()).not.toHaveProperty('data');
    } finally {
      await seedBasePriceSql(h.em(), line.productId, line.unitPrice);
    }
  });

  it.each(['unpriced first', 'unavailable first'] as const)('reports unavailable foreign history before unpriced lines (%s)', async (order) => {
    const { cart, items } = await ordinaryBasket();
    const unpriced = items[0]!;
    const em = h.em().fork();
    // A line left behind by a product that no longer exists.
    const unavailable = em.create(CartItem, {
      cartId: cart.id, productId: randomUUID(), quantity: 1,
      unitPrice: '12.3400', currency: 'EUR',
      createdAt: new Date(unpriced.createdAt.getTime() + (order === 'unpriced first' ? 1 : -1)),
    });
    await em.persist(unavailable).flush();
    await removeBasePriceSql(h.em(), unpriced.productId);
    try {
      const before = await state(cart.id);
      const res = await preview();

      expect.soft(await state(cart.id)).toEqual(before);
      expect.soft(res.statusCode, res.body).toBe(404);
      expect.soft(res.json()).toMatchObject({
        error: { code: 'PRODUCT_NOT_FOUND', details: { cartItemIds: [unavailable.id] } },
      });
      expect.soft(res.json()).not.toHaveProperty('data');
    } finally {
      await seedBasePriceSql(h.em(), unpriced.productId, unpriced.unitPrice);
    }
  });

  it('placement refuses and refreshes a homogeneous PLN basket with a stale unit price', async () => {
    const { cart, line } = await stalePlnBasket();
    const before = await state(cart.id);
    const spies = financialSpies();
    const res = await place();
    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json(), res.body).toMatchObject({ error: { code: 'CART_PRICE_CHANGED' } });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    const after = await state(cart.id);
    expect.soft(after).toMatchObject({ orders: before.orders, payments: before.payments, stock: before.stock });
    expect.soft(after.cart).toMatchObject([{ id: cart.id, status: 'active', completed_order_id: null }]);
    expect.soft(after.items).toMatchObject([{
      id: line.id, quantity: line.quantity, currency: 'PLN', unit_price: line.unitPrice,
    }]);
  });

  it('placement reports price drift and refreshes a stale mixed basket without financial side effects', async () => {
    const { cart, expectedUnitPrice } = await mixedBasket();
    const before = await state(cart.id);
    const spies = financialSpies();
    const res = await place();
    expect.soft(res.statusCode, res.body).toBe(409);
    expect.soft(res.json(), res.body).toMatchObject({ error: { code: 'CART_PRICE_CHANGED' } });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    const after = await state(cart.id);
    expect.soft(after).toMatchObject({ orders: before.orders, payments: before.payments, stock: before.stock });
    expect.soft(after.cart).toMatchObject([{ id: cart.id, status: 'active', completed_order_id: null }]);
    expect.soft(after.items, 'same lines at current PLN prices after rollback').toMatchObject(
      before.items.map(({ id, quantity }) => ({
        id, quantity, currency: 'PLN', unit_price: expectedUnitPrice,
      })),
    );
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

  it('offers global PLN delivery but not global EUR delivery on a PLN channel with stale mixed lines', async () => {
    await mixedBasket();
    const em = h.em().fork();
    const eur = em.create(DeliveryMethod, {
      code: 'stale_mixed_eur_pickup', name: { 'en-US': 'EUR pickup' },
      currency: 'EUR', cost: '0.00', status: 'active', adapter: 'personal_pickup',
    });
    await em.persist(eur).flush();
    try {
      expect(await sql('select delivery_method_id from sales_channel_delivery_methods where delivery_method_id in (?, ?)',
        [SEED_DELIVERY_METHOD_ID, eur.id])).toEqual([]);
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/delivery-methods', cookies: BUYER });
      expect(res.statusCode, res.body).toBe(200);
      const ids = res.json().data.map((method: { id: string }) => method.id);
      expect.soft(ids).toContain(SEED_DELIVERY_METHOD_ID);
      expect.soft(ids).not.toContain(eur.id);
    } finally {
      await em.remove(eur).flush();
    }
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
      const details = { orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR' };
      expect.soft(quoted.statusCode, quoted.body).toBe(409);
      expect.soft(quoted.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
      expect.soft(quoted.json().error?.details).toEqual(details);
      expect.soft(placed.statusCode, placed.body).toBe(409);
      expect.soft(placed.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
      expect.soft(placed.json().error?.details).toEqual(details);
    } finally {
      await sql('update sales_channels set currencies = ?::jsonb where id = ?', [JSON.stringify(originalCurrencies), channelId]);
    }
  });

  it.each(['preview', 'placement'] as const)('%s refuses incompatible delivery even when the line price and delivery cost are zero', async (endpoint) => {
    const oldPrice = await sql(`select amount from price_list_matrix_entries where product_id = ? and price_list_id =
      (select id from price_lists where currency_code = 'PLN' and is_system = true) and variant_id is null`, [SEED_PRODUCT_101_ID]);
    await seedBasePriceSql(h.em(), SEED_PRODUCT_101_ID, '0.00');
    try {
      const { cart, items } = await ordinaryBasket();
      expect(Number(items[0]!.unitPrice)).toBe(0);
      await methodCurrency('EUR');
      const method = await h.em().fork().findOneOrFail(DeliveryMethod, { id: SEED_DELIVERY_METHOD_ID });
      expect(method.currency).toBe('EUR');
      expect(Number(method.cost)).toBe(0);
      const before = await state(cart.id);
      const spies = financialSpies();
      const res = await (endpoint === 'preview' ? preview() : place());
      expect.soft(res.statusCode, res.body).toBe(409);
      expect.soft(res.json().error).toMatchObject({ code: 'ORDER_CURRENCY_MISMATCH' });
      expect.soft(res.json().error?.details).toEqual({
        orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR',
      });
      expect.soft(spies.reserve).not.toHaveBeenCalled();
      expect.soft(spies.payment).not.toHaveBeenCalled();
      expect.soft(await state(cart.id)).toEqual(before);
    } finally {
      if (oldPrice[0]) await seedBasePriceSql(h.em(), SEED_PRODUCT_101_ID, oldPrice[0].amount);
    }
  });
});
