import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Cart, CartItem, Order, StockLevel } from '../../helpers/package-entities.js';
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
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

const BUYER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };

/**
 * `specs/199-quote-request-parties/` T038 (FR-024, research R-09, contracts/admin-api.md §8) —
 * A quote's agreed line currency remains the placed order's currency. All baskets refuse
 * `409 ORDER_CURRENCY_MISMATCH` (`{ orderCurrency, lineCurrencies }`) when their lines
 * mix currencies or differ from the selected delivery method, before financial writes.
 *
 * The quote is raised on an EUR-only probe channel; the seeded delivery method is PLN and is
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
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    });
  const ordersOf = () => h.em().fork().count(Order, {}, { filters: false });

  beforeAll(async () => {
    h = await setupBackendServer();
    probe = await seedProbeChannelAssortment(h.em(), 'curguard', { currency: 'EUR' });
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
    await methodCurrency('PLN');
  });

  afterAll(async () => {
    await sql('update "quote_requests" set "sales_channel_id" = null where "sales_channel_id" = ?', [probe.id]);
    await teardownBackendServer(h);
  });

  it('an EUR quote basket with a PLN delivery method: 409 ORDER_CURRENCY_MISMATCH, nothing written (US2-8)', async () => {
    const { cartId } = await eurQuoteBasket();
    const orders = await ordersOf();
    const res = await place(probe.code);
    expect(res.statusCode, res.body).toBe(409);
    const error = (res.json() as { error: { code: string; details?: unknown } }).error;
    expect(error.code).toBe('ORDER_CURRENCY_MISMATCH');
    expect(error.details).toEqual({ orderCurrency: 'PLN', lineCurrencies: ['EUR'] });
    expect(await ordersOf()).toBe(orders);
    const cart = await h.em().fork().findOneOrFail(Cart, { id: cartId });
    expect(cart.completedOrderId ?? null).toBeNull();
    expect(await h.em().fork().count(CartItem, { cartId })).toBe(1);
  });

  it('an EUR quote basket with an EUR delivery method: an EUR order (SC-003)', async () => {
    await eurQuoteBasket();
    await methodCurrency('EUR');
    const res = await place(probe.code);
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    expect((await h.em().fork().findOneOrFail(Order, { id }, { filters: false })).currency).toBe('EUR');
  });

  it('keeps a previously agreed EUR basket in EUR after the channel default changes', async () => {
    await eurQuoteBasket();
    await methodCurrency('EUR');
    await sql('update "sales_channels" set "default_currency" = ? where "id" = ?', ['PLN', probe.id]);
    try {
      const res = await place(probe.code);
      expect(res.statusCode, res.body).toBe(201);
      const { id } = (res.json() as { data: { id: string } }).data;
      expect((await h.em().fork().findOneOrFail(Order, { id }, { filters: false })).currency).toBe('EUR');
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
    const res = await place();
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('ORDER_CURRENCY_MISMATCH');
  });
});
