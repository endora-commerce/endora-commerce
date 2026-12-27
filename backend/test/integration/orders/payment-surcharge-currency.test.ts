import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinePricesPort, PaymentMethodReadPort } from '@endora-commerce/contracts';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import type { PaymentPlacementApplyPort } from '@endora-commerce/mod-orders/ports';
import type { CreditLimitPort } from '@endora-commerce/mod-credit-limits/ports';
import { Cart, CartItem, CreditLimit, Order, PaymentMethod, StockLevel } from '../../helpers/package-entities.js';
import { seedProbeChannelAssortment, type ChannelAssortment } from '../../helpers/channel-assortment-fixture.js';
import { createMinimumProduct, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';
import { seedBasePriceSql } from '../../helpers/price-book-sql.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { SEED_ADDRESS_BILLING_ID, SEED_ADDRESS_DELIVERY_ID, SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID, topUpStock } from '../../helpers/seed-commerce.js';

const BUYER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const methods = { deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID };
const placement = { ...methods, billingAddressId: SEED_ADDRESS_BILLING_ID, deliveryAddressId: SEED_ADDRESS_DELIVERY_ID };

/**
 * Originally RED with currency injected at the read boundary before the column
 * existed. Now configure a real persisted method; the read spy only observes.
 * All original refusal, totals and side-effect assertions remain in place.
 */
describe('order surcharge currency guard at the payment read boundary (#2467)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let eurChannel: ChannelAssortment;
  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    // Establish channel access before the first buyer request caches it.
    eurChannel = await seedProbeChannelAssortment(h.em(), 'free-surcharge', { currency: 'EUR' });
    await seedBasePriceSql(h.em(), eurChannel.soldHereId, '12.34', 'EUR');
    const seeded = await h.em().findOneOrFail(StockLevel, { productId: SEED_PRODUCT_101_ID });
    await h.em().persist(h.em().create(StockLevel, {
      productId: eurChannel.soldHereId, warehouseId: seeded.warehouseId, onHand: 100, reserved: 0,
    })).flush();
    await sql(`insert into warehouse_channel_assignments (id, warehouse_id, sales_channel_id, is_default, sort_order, created_at)
      select gen_random_uuid(), warehouse_id, ?, true, 0, now() from warehouse_channel_assignments
      where sales_channel_id = ? and is_default`, [eurChannel.id, channelId]);
  }, 60_000);
  beforeEach(async () => {
    await sql("update carts set status = 'completed' where customer_account_id = ? and status = 'active'", [TEST_CUSTOMER_ID]);
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    await sql("update delivery_methods set currency = 'PLN' where id = ?", [SEED_DELIVERY_METHOD_ID]);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => { if (h) await teardownBackendServer(h); });

  async function configure(amount: string, currency: string | null) {
    await sql('update payment_methods set additional_price = ?, currency = ? where id = ?',
      [amount, currency, SEED_PAYMENT_METHOD_ID]);
    const port = (h.container.cradle as unknown as { paymentMethodReadPort: PaymentMethodReadPort }).paymentMethodReadPort;
    return vi.spyOn(port, 'findById');
  }

  async function basket() {
    const added = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', cookies: BUYER,
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 2 } });
    expect(added.statusCode, added.body).toBe(200);
    const cart = await h.em().fork().findOneOrFail(Cart, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId, status: 'active' });
    const items = await h.em().fork().find(CartItem, { cartId: cart.id });
    expect(items.map((item) => item.currency)).toEqual(['PLN']);
    return cart;
  }

  async function state(cartId: string) {
    return {
      cart: await sql('select * from carts where id = ?', [cartId]),
      items: await sql('select * from cart_items where cart_id = ? order by id', [cartId]),
      orders: await sql('select id from orders where organization_id = ? order by id', [TEST_ORGANIZATION_ID]),
      stock: await sql('select id, reserved from stock_levels where product_id = ? order by id', [SEED_PRODUCT_101_ID]),
    };
  }

  const adminPreview = (items: Array<{ productId: string; quantity: number }>, selection: Partial<typeof methods> = methods) =>
    h.app.inject({ method: 'POST', url: '/api/v1/admin/orders/preview', cookies: ADMIN,
      payload: { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId, items, ...selection } });

  it('refuses incompatible checkout preview before computing totals', async () => {
    await basket();
    const read = await configure('10.00', 'EUR');
    const result = await h.app.inject({ method: 'POST', url: '/api/v1/orders/preview-total', cookies: BUYER, payload: methods });
    expect(read).toHaveBeenCalledWith(SEED_PAYMENT_METHOD_ID);
    expect.soft(result.statusCode, result.body).toBe(409);
    expect(result.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
    expect(result.json().error.details).toMatchObject({ code: 'payment_surcharge_currency_mismatch',
      methodType: 'payment', orderCurrency: 'PLN', paymentCurrency: 'EUR', lineCurrencies: ['PLN'] });
  });

  it.each([
    { language: 'en', payment: 'The selected payment method does not match the sales channel currency (PLN). Choose a compatible payment method.',
      delivery: 'Basket prices and the selected delivery method must use the sales channel currency (PLN).' },
    { language: 'pl', payment: 'Wybrana metoda płatności nie odpowiada walucie kanału sprzedaży (PLN). Wybierz zgodną metodę płatności.',
      delivery: 'Ceny w koszyku i wybrana metoda dostawy muszą używać waluty kanału sprzedaży (PLN).' },
  ])('localizes payment refusals and preserves the legacy delivery message ($language)', async ({ language, payment, delivery }) => {
    await basket();
    await configure('10.00', 'EUR');
    const headers = { 'accept-language': language };
    for (const [url, payload] of [['/api/v1/orders/preview-total', methods], ['/api/v1/orders', placement]] as const) {
      const refusal = await h.app.inject({ method: 'POST', url, cookies: BUYER, headers, payload });
      expect.soft(refusal.statusCode, refusal.body).toBe(409);
      expect.soft(refusal.json().error).toEqual({ code: 'ORDER_CURRENCY_MISMATCH', message: payment, requestId: expect.any(String), details: {
        code: 'payment_surcharge_currency_mismatch', methodType: 'payment', orderCurrency: 'PLN', paymentCurrency: 'EUR', lineCurrencies: ['PLN'],
      } });
      expect.soft(refusal.headers['content-language']).toBe(language);
    }
    await configure('0.00', null);
    await sql("update delivery_methods set currency = 'EUR' where id = ?", [SEED_DELIVERY_METHOD_ID]);
    for (const [url, payload] of [['/api/v1/orders/preview-total', methods], ['/api/v1/orders', placement]] as const) {
      const refusal = await h.app.inject({ method: 'POST', url, cookies: BUYER, headers, payload });
      expect.soft(refusal.statusCode, refusal.body).toBe(409);
      expect.soft(refusal.json().error).toEqual({ code: 'ORDER_CURRENCY_MISMATCH', message: delivery, requestId: expect.any(String),
        details: { orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR' } });
      expect.soft(refusal.headers['content-language']).toBe(language);
    }
  });

  it('reports channel unavailability before surcharge currency in buyer preview and placement', async () => {
    const cart = await basket();
    const em = h.em().fork();
    const method = em.create(PaymentMethod, { code: 'other-channel-surcharge', name: { default: 'Other channel' },
      kind: 'bank_transfer', adapter: 'bank_transfer', additionalPrice: '10.00', currency: 'EUR',
      statusOnPending: 'new', statusOnSuccess: 'paid', statusOnFailure: 'on_hold' });
    await em.persist(method).flush();
    await sql('insert into sales_channel_payment_methods (sales_channel_id, payment_method_id) values (?, ?)',
      [eurChannel.id, method.id]);
    const before = await state(cart.id);
    for (const [url, body] of [['/api/v1/orders/preview-total', methods], ['/api/v1/orders', placement]] as const) {
      const result = await h.app.inject({ method: 'POST', url, cookies: BUYER,
        payload: { ...body, paymentMethodId: method.id } });
      expect.soft(result.statusCode, `${url}: ${result.body}`).toBe(400);
      expect.soft(result.json(), url).toMatchObject({ error: { code: 'ORDER_PAYMENT_METHOD_UNAVAILABLE',
        details: { code: 'payment_method_not_in_sales_channel', salesChannelId: channelId, paymentMethodId: method.id } } });
    }
    expect(await state(cart.id)).toEqual(before);
  });

  it('refuses direct placement without reserving stock, opening payment or consuming the basket', async () => {
    const cart = await basket();
    await configure('10.00', 'EUR');
    const cradle = h.container.cradle as unknown as {
      inventoryReservationApplyPort: InventoryReservationApplyPort;
      paymentPlacementApplyPort: PaymentPlacementApplyPort;
    };
    const reserve = vi.spyOn(cradle.inventoryReservationApplyPort, 'reserveForPlacement');
    const payment = vi.spyOn(cradle.paymentPlacementApplyPort, 'openForOrder');
    const before = await state(cart.id);
    const result = await h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: BUYER, payload: placement });
    expect.soft(result.statusCode, result.body).toBe(409);
    expect.soft(result.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
    expect.soft(result.json().error.details).toMatchObject({ code: 'payment_surcharge_currency_mismatch',
      methodType: 'payment', orderCurrency: 'PLN', paymentCurrency: 'EUR', lineCurrencies: ['PLN'] });
    expect.soft(reserve).not.toHaveBeenCalled();
    expect.soft(payment).not.toHaveBeenCalled();
    expect.soft(await state(cart.id)).toEqual(before);
  });

  it.each(['preview', 'create'])('refuses incompatible admin %s and cleans up any temporary basket', async (operation) => {
    const cart = await basket();
    const em = h.em().fork();
    const method = em.create(PaymentMethod, { code: `admin-surcharge-credit-${Date.now()}`,
      name: { 'en-US': 'Admin surcharge credit probe' }, kind: 'credit_limit', adapter: 'credit_limit',
      additionalPrice: '10.00', currency: 'EUR', statusOnPending: 'new', statusOnSuccess: 'paid', statusOnFailure: 'on_hold' });
    await em.persist(method).flush();
    const existingLimit = await em.findOne(CreditLimit, { organizationId: TEST_ORGANIZATION_ID });
    if (!existingLimit) {
      await em.persist(em.create(CreditLimit, {
        organizationId: TEST_ORGANIZATION_ID, grantedAmount: '10000.00', currency: 'PLN',
      })).flush();
    }
    const cradle = h.container.cradle as unknown as {
      inventoryReservationApplyPort: InventoryReservationApplyPort;
      paymentPlacementApplyPort: PaymentPlacementApplyPort;
      creditLimitService: CreditLimitPort;
    };
    const reserveStock = vi.spyOn(cradle.inventoryReservationApplyPort, 'reserveForPlacement');
    const openPayment = vi.spyOn(cradle.paymentPlacementApplyPort, 'openForOrder');
    const reserveCredit = vi.spyOn(cradle.creditLimitService, 'reserve');
    const before = await state(cart.id);
    const basketsBefore = await sql('select id from carts where customer_account_id = ? order by id', [TEST_CUSTOMER_ID]);
    const effectsBefore = {
      payments: await sql('select id from payments order by id'),
      creditReservations: await sql('select id from credit_limit_reservations order by id'),
    };
    const result = await h.app.inject({ method: 'POST',
      url: operation === 'preview' ? '/api/v1/admin/orders/preview' : '/api/v1/admin/orders', cookies: ADMIN,
      payload: { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2 }], ...(operation === 'preview' ? methods : placement),
        paymentMethodId: method.id },
    });
    expect.soft(result.statusCode, result.body).toBe(409);
    expect.soft(result.json()).toMatchObject({ error: {
      code: 'ORDER_CURRENCY_MISMATCH',
      details: {
        code: 'payment_surcharge_currency_mismatch', methodType: 'payment',
        orderCurrency: 'PLN', paymentCurrency: 'EUR', lineCurrencies: ['PLN'],
      },
    } });
    expect.soft(reserveStock).not.toHaveBeenCalled();
    expect.soft(openPayment).not.toHaveBeenCalled();
    expect.soft(reserveCredit).not.toHaveBeenCalled();
    expect.soft(await state(cart.id)).toEqual(before);
    expect.soft(await sql('select id from carts where customer_account_id = ? order by id', [TEST_CUSTOMER_ID])).toEqual(basketsBefore);
    expect.soft({
      payments: await sql('select id from payments order by id'),
      creditReservations: await sql('select id from credit_limit_reservations order by id'),
    }).toEqual(effectsBefore);
  });

  it('keeps the unpriced and unavailable diagnostics without quoting a foreign surcharge', async () => {
    const run = minimumFixtureRun();
    const unpriced = await createMinimumProduct(h.em().fork(), { sku: `SUR-UNPRICED-${run}`,
      nameEn: 'Unpriced probe', namePl: 'Produkt bez ceny', channelIds: [channelId] });
    await sql('delete from price_list_matrix_entries where product_id = ?', [unpriced.id]);
    await configure('10.00', 'EUR');
    const result = await adminPreview([
      { productId: unpriced.id, quantity: 2 },
      { productId: '00000000-0000-4000-8000-000000002467', quantity: 2 },
    ]);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().data).toMatchObject({
      lines: [{ unavailable: true, lineTotal: 0 }, { unavailable: true, lineTotal: 0 }],
      messages: [{ productId: unpriced.id, code: 'UNPRICED' }, { code: 'PRODUCT_NOT_FOUND' }],
      summary: { subtotal: 0, paymentSurcharge: 0, total: 0, currency: 'PLN' },
    });
  });

  it('keeps the below-minimum diagnostic when the only priced candidate cannot enter the totals', async () => {
    const product = await createMinimumProduct(h.em().fork(), { sku: `SUR-MIN-${minimumFixtureRun()}`,
      nameEn: 'Minimum probe', namePl: 'Produkt z minimum', channelIds: [channelId], minOrderQuantity: 10 });
    await configure('10.00', 'EUR');
    const result = await adminPreview([{ productId: product.id, quantity: 2 }]);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().data).toMatchObject({
      lines: [{ productId: product.id, unavailable: true, lineTotal: 0 }],
      messages: [{ productId: product.id, code: 'BELOW_MINIMUM_QUANTITY', minimum: 10 }],
      summary: { subtotal: 0, paymentSurcharge: 0, total: 0 },
    });
  });

  it('refuses an off-channel priced line before quoting any admin surcharge', async () => {
    const product = await createMinimumProduct(h.em().fork(), { sku: `SUR-PRICED-${minimumFixtureRun()}`,
      nameEn: 'Priced probe', namePl: 'Produkt z ceną', channelIds: [channelId] });
    await seedBasePriceSql(h.em(), product.id, '12.34');
    await configure('10.00', 'PLN');
    const pricing = h.container.resolve<LinePricesPort>('pricingService');
    const resolve = pricing.resolveLinePrices.bind(pricing);
    // A pricing result in EUR does not turn a PLN-channel order into EUR.
    vi.spyOn(pricing, 'resolveLinePrices').mockImplementation(async (input) =>
      new Map(Array.from(await resolve(input), ([key, price]) => [key, price && { ...price, currency: 'EUR' }])));
    const items = [{ productId: product.id, quantity: 2 }];
    const without = await adminPreview(items, { deliveryMethodId: methods.deliveryMethodId });
    const withSurcharge = await adminPreview(items);
    for (const result of [without, withSurcharge]) {
      expect(result.statusCode, result.body).toBe(409);
      expect(result.json().error).toMatchObject({ code: 'ORDER_CURRENCY_MISMATCH',
        details: { orderCurrency: 'PLN', lineCurrencies: ['EUR'] } });
    }
  });

  it('previews and places compatible paid and free methods, increasing the paid total by exactly the surcharge', async () => {
    const surcharge = '10.00';
    const totals = [];
    for (const [amount, currency] of [['0.00', null], [surcharge, 'PLN']] as const) {
      await basket();
      await configure(amount, currency);
      const preview = await h.app.inject({ method: 'POST', url: '/api/v1/orders/preview-total', cookies: BUYER, payload: methods });
      expect(preview.statusCode, preview.body).toBe(200);
      expect(preview.json().data).toMatchObject({ currency: 'PLN', paymentSurcharge: Number(amount) });
      const placed = await h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: BUYER, payload: placement });
      expect(placed.statusCode, placed.body).toBe(201);
      const order = await h.em().fork().findOneOrFail(Order, { id: placed.json().data.id }, { filters: false });
      expect(Number(order.total)).toBe(preview.json().data.total);
      expect(order.currency).toBe('PLN');
      totals.push(Number(order.total));
    }
    // Compare two independently placed orders in minor units, not two calls
    // into the same totals computation with the same method.
    expect(Math.round(totals[1]! * 100) - Math.round(totals[0]! * 100)).toBe(Math.round(Number(surcharge) * 100));
  });

  it.each(['PLN', 'EUR'])('places a persisted currency-independent free method on a %s channel', async (currency) => {
    await configure('0.00', null);
    const persisted = await sql('select additional_price, currency from payment_methods where id = ?', [SEED_PAYMENT_METHOD_ID]);
    expect(Number(persisted[0]!.additional_price)).toBe(0);
    expect(persisted[0]!.currency).toBeNull();
    const headers = currency === 'EUR' ? { 'x-sales-channel': eurChannel.code } : {};
    const productId = currency === 'EUR' ? eurChannel.soldHereId : SEED_PRODUCT_101_ID;
    const added = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', cookies: BUYER, headers,
      payload: { productId, quantity: 2 } });
    expect(added.statusCode, added.body).toBe(200);
    const cart = await h.em().fork().findOneOrFail(Cart, { customerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: currency === 'EUR' ? eurChannel.id : channelId, status: 'active' });
    const lines = await h.em().fork().find(CartItem, { cartId: cart.id });
    expect(lines.map((line) => line.currency)).toEqual([currency]);
    await sql('update delivery_methods set currency = ? where id = ?', [currency, SEED_DELIVERY_METHOD_ID]);
    const catalogue = await h.app.inject({ method: 'GET', url: '/api/v1/payment-methods', cookies: BUYER, headers });
    expect(catalogue.statusCode, catalogue.body).toBe(200);
    expect(catalogue.json().data.map((method: { id: string }) => method.id)).toContain(SEED_PAYMENT_METHOD_ID);
    const preview = await h.app.inject({ method: 'POST', url: '/api/v1/orders/preview-total', cookies: BUYER, headers, payload: methods });
    expect(preview.statusCode, preview.body).toBe(200);
    const subtotal = currency === 'EUR' ? 24.68 : 39.98;
    const totals = preview.json().data;
    expect(totals).toMatchObject({ currency, subtotal, paymentSurcharge: 0, deliveryTotal: 0, discountTotal: 0 });
    expect(totals.total).toBe(Number((subtotal + totals.taxTotal).toFixed(2)));
    const placed = await h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: BUYER, headers, payload: placement });
    expect(placed.statusCode, placed.body).toBe(201);
    const order = await h.em().fork().findOneOrFail(Order, { id: placed.json().data.id }, { filters: false });
    expect(order.currency).toBe(currency);
    expect(Number(order.subtotal)).toBe(subtotal);
    expect(Number(order.taxTotal)).toBe(totals.taxTotal);
    expect(Number(order.deliveryTotal)).toBe(0);
    expect(Number(order.total)).toBe(totals.total);
  });

  it('refuses mismatched credit surcharges before all financial effects, then reserves real credit when compatible', async () => {
    const cart = await basket();
    const em = h.em().fork();
    const method = em.create(PaymentMethod, { code: 'surcharge-credit-probe', name: { 'en-US': 'Credit surcharge probe' },
      kind: 'credit_limit', adapter: 'credit_limit', additionalPrice: '10.00', currency: 'EUR',
      statusOnPending: 'new', statusOnSuccess: 'paid', statusOnFailure: 'on_hold' });
    const limit = await em.findOne(CreditLimit, { organizationId: TEST_ORGANIZATION_ID })
      ?? em.create(CreditLimit, { organizationId: TEST_ORGANIZATION_ID, grantedAmount: '10000.00', currency: 'PLN' });
    limit.grantedAmount = '10000.00';
    limit.currency = 'PLN';
    await em.persist([method, limit]).flush();
    const stored = await h.em().fork().findOneOrFail(PaymentMethod, { id: method.id });
    expect(stored).toMatchObject({ kind: 'credit_limit', adapter: 'credit_limit', currency: 'EUR' });
    expect(Number(stored.additionalPrice)).toBe(10);
    const credit = h.container.resolve<CreditLimitPort>('creditLimitService');
    const reserveCredit = vi.spyOn(credit, 'reserve');
    const reserveStock = vi.spyOn(h.container.resolve<InventoryReservationApplyPort>('inventoryReservationApplyPort'), 'reserveForPlacement');
    const openPayment = vi.spyOn(h.container.resolve<PaymentPlacementApplyPort>('paymentPlacementApplyPort'), 'openForOrder');
    const financialState = async () => ({
      ...await state(cart.id),
      credit: await sql('select * from credit_limit_reservations order by id'),
      payments: await sql('select * from payments order by id'),
    });
    const before = await financialState();
    const payload = { ...placement, paymentMethodId: method.id };
    const refused = await h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: BUYER, payload });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({ error: { code: 'ORDER_CURRENCY_MISMATCH' } });
    expect(reserveCredit).not.toHaveBeenCalled();
    expect(reserveStock).not.toHaveBeenCalled();
    expect(openPayment).not.toHaveBeenCalled();
    expect(await financialState()).toEqual(before);

    // Positive control: the same persisted method, grant and untouched basket
    // must reach the real ports once only its surcharge denomination is fixed.
    await sql("update payment_methods set currency = 'PLN' where id = ?", [method.id]);
    const accepted = await h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: BUYER, payload });
    expect(accepted.statusCode, accepted.body).toBe(201);
    const orderId = accepted.json().data.id;
    const order = await h.em().fork().findOneOrFail(Order, { id: orderId }, { filters: false });
    expect(reserveCredit).toHaveBeenCalledTimes(1);
    expect(reserveCredit).toHaveBeenCalledWith(expect.objectContaining({ organizationId: TEST_ORGANIZATION_ID,
      orderId, amount: Number(order.total), currency: 'PLN' }));
    expect(reserveStock).toHaveBeenCalled();
    expect(openPayment).toHaveBeenCalledTimes(1);
    const reservations = await sql('select amount, currency, status from credit_limit_reservations where order_id = ? and credit_limit_id = ?', [orderId, limit.id]);
    expect(reservations).toHaveLength(1);
    expect(Number(reservations[0]!.amount)).toBe(Number(order.total));
    expect(reservations[0]!).toMatchObject({ currency: 'PLN', status: 'active' });
    expect(await sql('select id from payments where order_id = ?', [orderId])).toHaveLength(1);
  });
});
