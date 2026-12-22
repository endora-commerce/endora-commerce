import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CartPlacementApplyPort } from '@endora-commerce/mod-carts/ports';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import type { PaymentPlacementApplyPort } from '@endora-commerce/mod-orders/ports';
import { Cart, CartItem, Order, QuoteRequest, StockLevel } from '../../helpers/package-entities.js';
import { seedProbeChannelAssortment, type ChannelAssortment } from '../../helpers/channel-assortment-fixture.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

const BUYER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const METHODS = { deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID };

/**
 * `specs/199-quote-request-parties/` T038 (FR-024, research R-09, contracts/admin-api.md §8) —
 * A quote retains its agreed line prices. Checkout checks the delivery method against
 * the channel's default currency before the line checks and any financial writes (#2151).
 *
 * The quote is raised on an EUR-default probe channel; the seeded delivery method is PLN and is
 * switched to EUR for the case that must pass, then back.
 */
describe('orders — the currency guard for a basket made from a quote (199 T038)', () => {
  let h: BackendServerHandle;
  let probe: ChannelAssortment;

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const methodCurrency = (currency: string) =>
    sql(`update "delivery_methods" set "currency" = ? where "id" = ?`, [currency, SEED_DELIVERY_METHOD_ID]);

  /** An EUR quote, approved and converted on its channel: the buyer's EUR basket on the probe. */
  async function eurQuoteBasket(): Promise<{ quoteId: string; cartId: string }> {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: BUYER,
      headers: { 'x-sales-channel': probe.code },
      payload: { items: [{ productId: probe.soldHereId, quantity: 2, desiredUnitPrice: 10 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const rfq = (created.json() as { data: { id: string; version: number } }).data;
    const priced = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${rfq.id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${rfq.version}"` },
      payload: { items: [{ productId: probe.soldHereId, quantity: 2, agreedUnitPrice: 7 }] },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${rfq.id}`, cookies: BUYER });
    const { currentRevisionNumber } = (detail.json() as { data: { currentRevisionNumber: number } }).data;
    const accepted = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${rfq.id}/accept-revision`,
      cookies: BUYER,
      payload: { expectedRevisionNumber: currentRevisionNumber },
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    const converted = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${rfq.id}/convert-to-order`,
      cookies: BUYER,
      headers: { 'x-sales-channel': probe.code },
      payload: {},
    });
    expect(converted.statusCode, converted.body).toBe(200);
    return { quoteId: rfq.id, cartId: (converted.json() as { data: { cartId: string } }).data.cartId };
  }

  const place = (channelCode?: string) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: BUYER,
      headers: channelCode ? { 'x-sales-channel': channelCode } : {},
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        ...METHODS,
      },
    });
  const preview = () => h.app.inject({
    method: 'POST', url: '/api/v1/orders/preview-total', cookies: BUYER,
    headers: { 'x-sales-channel': probe.code }, payload: METHODS,
  });
  async function state(cartId: string) {
    return {
      cart: await sql('select * from carts where id = ?', [cartId]),
      items: await sql('select * from cart_items where cart_id = ? order by id', [cartId]),
      orders: await sql('select id from orders order by id'),
      payments: await sql('select id from payments order by id'),
      stock: await sql('select id, reserved from stock_levels where product_id in (?, ?) order by id',
        [probe.soldHereId, SEED_PRODUCT_101_ID]),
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

  async function expectQuoteDeliveryRefusal(
    endpoint: 'preview' | 'placement',
    { cartId, quoteId }: { cartId: string; quoteId: string },
    details: { orderCurrency: string; lineCurrencies: string[]; deliveryMethodCurrency: string },
  ) {
    const quoteState = () => sql('select status, converted_order_id from quote_requests where id = ?', [quoteId]);
    const beforeQuote = await quoteState();
    expect(beforeQuote).toEqual([{ status: 'Approved', converted_order_id: null }]);
    const before = await state(cartId);
    expect(before.cart).toMatchObject([{
      id: cartId, status: 'active', sales_channel_id: probe.id,
      source_quote_request_id: quoteId, completed_order_id: null,
    }]);
    expect(before.items).toMatchObject([{
      currency: 'EUR', unit_price: '7.0000', quantity: 2,
      quote_request_id: quoteId, agreed_currency: 'EUR', agreed_unit_price: '7.0000', agreed_quantity: 2,
    }]);
    const spies = financialSpies();

    const res = await (endpoint === 'preview' ? preview() : place(probe.code));

    expect.soft(res.statusCode, res.body).toBe(409);
    const error = (res.json() as { error?: { code: string; details?: unknown } }).error;
    expect.soft(error?.code, res.body).toBe('ORDER_CURRENCY_MISMATCH');
    expect.soft(error?.details).toEqual(details);
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(await state(cartId)).toEqual(before);
    expect.soft(await quoteState()).toEqual(beforeQuote);
  }

  async function addPlnLineAndVerifyNoDrift(quoteId: string, cartId: string) {
    await sql('update sales_channels set default_currency = ? where id = ?', ['PLN', probe.id]);
    const added = await h.app.inject({
      method: 'POST', url: '/api/v1/cart/items', cookies: BUYER,
      headers: { 'x-sales-channel': probe.code },
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 2 },
    });
    expect(added.statusCode, added.body).toBeLessThan(300);

    const em = h.em().fork();
    const quote = await em.findOneOrFail(QuoteRequest, { id: quoteId });
    expect(quote.status).toBe('Approved');
    expect(quote.convertedOrderId ?? null).toBeNull();
    const cart = await em.findOneOrFail(Cart, { id: cartId });
    expect(cart).toMatchObject({ status: 'active', salesChannelId: probe.id, sourceQuoteRequestId: quoteId });
    const items = await em.find(CartItem, { cartId });
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.productId === probe.soldHereId)).toMatchObject({
      currency: 'EUR', unitPrice: '7.0000', quantity: 2, priceSource: 'agreed',
      quoteRequestId: quoteId, agreedCurrency: 'EUR', agreedUnitPrice: '7.0000', agreedQuantity: 2,
    });
    const plnLine = items.find((item) => item.productId === SEED_PRODUCT_101_ID);
    expect(plnLine).toMatchObject({ currency: 'PLN', unitPrice: '19.9900', quantity: 2 });
    expect(plnLine?.quoteRequestId ?? null).toBeNull();

    const { cartPlacementApplyPort } = h.container.cradle as unknown as { cartPlacementApplyPort: CartPlacementApplyPort };
    const drift = await cartPlacementApplyPort.findPriceDrift(h.em().fork(), { cartId, organizationId: TEST_ORGANIZATION_ID });
    expect(drift, 'the real pricing chain confirms both the EUR agreement and PLN list price').toEqual([]);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    probe = await seedProbeChannelAssortment(h.em(), 'curguard', { currency: 'EUR' });
    await sql('update sales_channels set currencies = ?::jsonb where id = ?', [JSON.stringify(['EUR', 'PLN']), probe.id]);
    await sql('insert into sales_channel_products (sales_channel_id, product_id) values (?, ?) on conflict do nothing',
      [probe.id, SEED_PRODUCT_101_ID]);
    // The seed stocks product 101 only: the probe's product gets a row in the same warehouse.
    const em = h.em();
    const seeded = await em.findOneOrFail(StockLevel, { productId: SEED_PRODUCT_101_ID });
    await em.persist(em.create(StockLevel, { productId: probe.soldHereId, warehouseId: seeded.warehouseId, onHand: 0, reserved: 0 })).flush();
    await topUpStock(h.em(), [probe.soldHereId, SEED_PRODUCT_101_ID]);
    // The probe ships from the default channel's warehouse, so stock is not what refuses.
    await sql(
      `insert into "warehouse_channel_assignments" ("id", "warehouse_id", "sales_channel_id", "is_default", "sort_order", "created_at")
       select gen_random_uuid(), "warehouse_id", ?, true, 0, now() from "warehouse_channel_assignments"
       where "sales_channel_id" = ? and "is_default"`,
      [probe.id, await systemDefaultSalesChannelId(h.em())],
    );
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await methodCurrency('PLN');
  });

  afterAll(async () => {
    await sql('update "quote_requests" set "sales_channel_id" = null where "sales_channel_id" = ?', [probe.id]);
    await teardownBackendServer(h);
  });

  it.each(['preview', 'placement'] as const)('%s refuses PLN delivery on an EUR quote channel without writes (US2-8)', async (endpoint) => {
    await expectQuoteDeliveryRefusal(endpoint, await eurQuoteBasket(), {
      orderCurrency: 'EUR', lineCurrencies: ['EUR'], deliveryMethodCurrency: 'PLN',
    });
  });

  it('an EUR quote basket with an EUR delivery method: an EUR order (SC-003)', async () => {
    await eurQuoteBasket();
    await methodCurrency('EUR');
    const quoted = await preview();
    expect(quoted.statusCode, quoted.body).toBe(200);
    expect(quoted.json().data.currency).toBe('EUR');
    const res = await place(probe.code);
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    expect((await h.em().fork().findOneOrFail(Order, { id }, { filters: false })).currency).toBe('EUR');
  });

  it.each(['preview', 'placement'] as const)('%s refuses EUR delivery for an EUR quote after the channel default changes to PLN', async (endpoint) => {
    const basket = await eurQuoteBasket();
    await methodCurrency('EUR');
    // The method is available to this buyer on this channel. Change only the channel default.
    const listed = await h.app.inject({
      method: 'GET', url: '/api/v1/delivery-methods', cookies: BUYER,
      headers: { 'x-sales-channel': probe.code },
    });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().data).toContainEqual(expect.objectContaining({ id: SEED_DELIVERY_METHOD_ID }));
    await sql('update "sales_channels" set "default_currency" = ? where "id" = ?', ['PLN', probe.id]);
    try {
      await expectQuoteDeliveryRefusal(endpoint, basket, {
        orderCurrency: 'PLN', lineCurrencies: ['EUR'], deliveryMethodCurrency: 'EUR',
      });
    } finally {
      await sql('update "sales_channels" set "default_currency" = ? where "id" = ?', ['EUR', probe.id]);
    }
  });

  it('an ordinary PLN basket refuses an EUR delivery method', async () => {
    const added = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      cookies: BUYER,
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
    });
    expect(added.statusCode, added.body).toBeLessThan(300);
    const cart = await h.em().fork().findOneOrFail(Cart, { status: 'active', salesChannelId: await systemDefaultSalesChannelId(h.em()) });
    const lines = await h.em().fork().find(CartItem, { cartId: cart.id });
    expect(cart.sourceQuoteRequestId ?? null).toBeNull();
    expect(lines.map((line) => line.currency)).toEqual(['PLN']);
    expect(lines.every((line) => line.quoteRequestId == null)).toBe(true);
    await methodCurrency('EUR');
    const method = await sql('select currency from delivery_methods where id = ?', [SEED_DELIVERY_METHOD_ID]);
    expect(method).toHaveLength(1);
    expect(method[0]!.currency).toBe('EUR');
    const before = await state(cart.id);
    const spies = financialSpies();
    const res = await place();
    expect.soft(res.statusCode, res.body).toBe(409);
    const error = (res.json() as { error?: { code: string; details?: unknown } }).error;
    expect.soft(error?.code, res.body).toBe('ORDER_CURRENCY_MISMATCH');
    expect.soft(error?.details).toEqual({ orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR' });
    expect.soft(spies.reserve).not.toHaveBeenCalled();
    expect.soft(spies.payment).not.toHaveBeenCalled();
    expect.soft(await state(cart.id)).toEqual(before);
  });

  it.each(['preview', 'placement'] as const)('%s refuses a confirmed EUR agreement with compatible PLN delivery on a PLN-default channel', async (endpoint) => {
    const { cartId, quoteId } = await eurQuoteBasket();
    await sql('update sales_channels set default_currency = ? where id = ?', ['PLN', probe.id]);
    try {
      const em = h.em().fork();
      expect(await em.findOneOrFail(QuoteRequest, { id: quoteId })).toMatchObject({ status: 'Approved' });
      expect(await em.find(CartItem, { cartId })).toMatchObject([{
        quoteRequestId: quoteId, currency: 'EUR', unitPrice: '7.0000', quantity: 2,
        agreedCurrency: 'EUR', agreedUnitPrice: '7.0000', agreedQuantity: 2,
      }]);
      const { cartPlacementApplyPort } = h.container.cradle as unknown as { cartPlacementApplyPort: CartPlacementApplyPort };
      expect(await cartPlacementApplyPort.findPriceDrift(em, { cartId, organizationId: TEST_ORGANIZATION_ID })).toEqual([]);
      const before = await state(cartId);
      const spies = financialSpies();

      const res = await (endpoint === 'preview' ? preview() : place(probe.code));

      expect.soft(res.statusCode, res.body).toBe(409);
      const error = (res.json() as { error?: { code: string; details?: unknown } }).error;
      expect.soft(error?.code, res.body).toBe('ORDER_CURRENCY_MISMATCH');
      expect.soft(error?.details).toEqual({ orderCurrency: 'PLN', lineCurrencies: ['EUR'] });
      expect.soft(spies.reserve).not.toHaveBeenCalled();
      expect.soft(spies.payment).not.toHaveBeenCalled();
      expect.soft(await state(cartId)).toEqual(before);
    } finally {
      await sql('update sales_channels set default_currency = ? where id = ?', ['EUR', probe.id]);
    }
  });

  it.each(['preview', 'placement'] as const)('%s refuses pricing-confirmed EUR and PLN lines with compatible PLN delivery', async (endpoint) => {
    const { cartId, quoteId } = await eurQuoteBasket();
    try {
      await addPlnLineAndVerifyNoDrift(quoteId, cartId);
      const before = await state(cartId);
      const spies = financialSpies();

      const res = await (endpoint === 'preview' ? preview() : place(probe.code));

      expect.soft(res.statusCode, res.body).toBe(409);
      const error = (res.json() as { error?: { code: string; details?: unknown } }).error;
      expect.soft(error?.code, res.body).toBe('ORDER_CURRENCY_MISMATCH');
      expect.soft(error?.details).toEqual({ orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'] });
      expect.soft(spies.reserve).not.toHaveBeenCalled();
      expect.soft(spies.payment).not.toHaveBeenCalled();
      expect.soft(await state(cartId)).toEqual(before);
    } finally {
      await sql('update sales_channels set default_currency = ? where id = ?', ['EUR', probe.id]);
    }
  });

  it('preview still refuses a confirmed EUR agreement when a different line has drifted', async () => {
    const { cartId, quoteId } = await eurQuoteBasket();
    try {
      await addPlnLineAndVerifyNoDrift(quoteId, cartId);
      await sql('update cart_items set unit_price = ? where cart_id = ? and product_id = ?', ['1.0000', cartId, SEED_PRODUCT_101_ID]);
      const { cartPlacementApplyPort } = h.container.cradle as unknown as { cartPlacementApplyPort: CartPlacementApplyPort };
      expect(await cartPlacementApplyPort.findPriceDrift(h.em().fork(), { cartId, organizationId: TEST_ORGANIZATION_ID })).toMatchObject([
        { productId: SEED_PRODUCT_101_ID, storedUnitPrice: '1.0000', storedCurrency: 'PLN' },
      ]);
      const before = await state(cartId);
      const spies = financialSpies();

      const res = await preview();

      expect.soft(res.statusCode, res.body).toBe(409);
      expect.soft(res.json().error?.code, res.body).toBe('ORDER_CURRENCY_MISMATCH');
      expect.soft(res.json().error?.details).toEqual({ orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'] });
      expect.soft(spies.reserve).not.toHaveBeenCalled();
      expect.soft(spies.payment).not.toHaveBeenCalled();
      expect.soft(await state(cartId)).toEqual(before);
    } finally {
      await sql('update sales_channels set default_currency = ? where id = ?', ['EUR', probe.id]);
    }
  });

  it('preview reports a currency mismatch for a drifted line whose current agreement is still in EUR', async () => {
    const { cartId } = await eurQuoteBasket();
    await sql('update sales_channels set default_currency = ? where id = ?', ['PLN', probe.id]);
    try {
      // Simulate a stale snapshot, leaving the actual EUR agreement intact.
      await sql('update cart_items set currency = ?, unit_price = ? where cart_id = ?', ['PLN', '1.0000', cartId]);
      const { cartPlacementApplyPort } = h.container.cradle as unknown as { cartPlacementApplyPort: CartPlacementApplyPort };
      expect(await cartPlacementApplyPort.findPriceDrift(h.em().fork(), { cartId, organizationId: TEST_ORGANIZATION_ID })).toMatchObject([
        { storedCurrency: 'PLN', currentCurrency: 'EUR', currentUnitPrice: '7.0000' },
      ]);
      const before = await state(cartId);
      const spies = financialSpies();

      const res = await preview();

      expect.soft(res.statusCode, res.body).toBe(409);
      expect.soft(res.json()).toMatchObject({
        error: {
          code: 'ORDER_CURRENCY_MISMATCH',
          details: { orderCurrency: 'PLN', lineCurrencies: ['EUR'] },
        },
      });
      expect.soft(res.json()).not.toHaveProperty('data');
      expect.soft(spies.reserve).not.toHaveBeenCalled();
      expect.soft(spies.payment).not.toHaveBeenCalled();
      expect.soft(await state(cartId)).toEqual(before);
    } finally {
      await sql('update sales_channels set default_currency = ? where id = ?', ['EUR', probe.id]);
    }
  });
});
