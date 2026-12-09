import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { OrderItem } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { checkOutBasket, convertQuoteRequestToCart, whenOrderCreatedSettled } from '../../helpers/quote-conversion.js';
import {
  acceptedMultiLineQuote,
  basketLines,
  resetConsolidation,
  setConsolidation,
} from '../../helpers/quote-consolidation.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const X = SEED_PRODUCT_101_ID;

/**
 * `specs/205-quote-conversion-line-consolidation/` FR-022 — consolidation belongs to a quote's
 * conversion and nothing else. With the setting **on** for every channel, the two other paths that
 * fill a basket or an order from lines keep one line per line:
 *
 * - a reorder of a placed order holding X on two lines at one price (`OrderReorderService` maps
 *   order lines one-to-one onto `replaceItemsForCustomer`; this pins it with the setting on);
 * - an administrator's order naming X twice at one price.
 */
describe('205 — reorder and admin order creation never merge, even with consolidation on', () => {
  let h: BackendServerHandle;
  let channelId = '';

  const orderLines = async (orderId: string) => {
    const em = h.em();
    em.clear();
    const items = await em.find(OrderItem, { orderId }, { filters: false, orderBy: { position: 'asc', createdAt: 'asc' } });
    return items.map((item) => [item.productId, item.quantity]);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    await topUpStock(h.em(), [X]);
  }, 120_000);

  beforeEach(async () => {
    await h
      .em()
      .getConnection()
      .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
        TEST_CUSTOMER_ID,
      ]);
    await resetConsolidation(h);
  });

  afterAll(async () => {
    if (!h) return;
    try {
      await resetConsolidation(h);
    } finally {
      await teardownBackendServer(h);
    }
  });

  it('a reorder of an order with X on two lines at one price seeds two basket lines', async () => {
    // The order to reorder: X×5 and X×3 at one price on two lines — placed with the setting off.
    const quoteId = await acceptedMultiLineQuote(h, {
      items: [
        { productId: X, quantity: 5, agreedUnitPrice: 10 },
        { productId: X, quantity: 3, agreedUnitPrice: 10 },
      ],
    });
    await convertQuoteRequestToCart(h, quoteId);
    const placed = await whenOrderCreatedSettled(h, () => checkOutBasket(h));
    expect(await orderLines(placed.id)).toEqual([
      [X, 5],
      [X, 3],
    ]);

    await setConsolidation(h, true);
    for (const [url, cookies] of [
      [`/api/v1/orders/${placed.id}/reorder`, CUSTOMER],
      [`/api/v1/admin/orders/${placed.id}/reorder`, ADMIN],
    ] as const) {
      const res = await h.app.inject({ method: 'POST', url, cookies });
      expect(res.statusCode, res.body).toBe(200);
      const { cartId } = (res.json() as { data: { cartId: string } }).data;
      expect((await basketLines(h, cartId)).map((l) => [l.productId, l.quantity])).toEqual([
        [X, 5],
        [X, 3],
      ]);
    }
  });

  it('an administrator’s order naming X twice at one price places two order lines', async () => {
    await setConsolidation(h, true);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: ADMIN,
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: channelId,
        items: [
          { productId: X, quantity: 5 },
          { productId: X, quantity: 3 },
        ],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const orderId = (res.json() as { data: { id: string } }).data.id;
    expect(await orderLines(orderId)).toEqual([
      [X, 5],
      [X, 3],
    ]);
  });
});
