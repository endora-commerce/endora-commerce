import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CartItem, Order, OrderItem, QuoteRequest, StockLevel } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { convertQuoteRequestToCart, whenOrderCreatedSettled } from '../../helpers/quote-conversion.js';
import {
  acceptedMultiLineQuote,
  basketLines,
  resetConsolidation,
  setConsolidation,
  type MultiLineQuoteItem,
} from '../../helpers/quote-consolidation.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const X = SEED_PRODUCT_101_ID;
const Y = SEED_PRODUCT_102_ID;
const PLACEMENT = {
  deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
  billingAddressId: SEED_ADDRESS_BILLING_ID,
  deliveryMethodId: SEED_DELIVERY_METHOD_ID,
  paymentMethodId: SEED_PAYMENT_METHOD_ID,
};

/**
 * `specs/205-quote-conversion-line-consolidation/` FR-015 – FR-017, FR-019 (US1-3, US1-4, SC-001,
 * SC-003) — an order placed from a basket whose quote lines were consolidated, against unchanged
 * `orders` and `carts` code (research R-8): it is the quote's order, the agreed price holds at the
 * summed quantity and not below it, the quote's validity binds the merged line as any other, and the
 * merged line is rounded once.
 *
 * Each "as for an unmerged line" claim is measured against a control: the same thing done with an
 * unmerged quote line, so the comparison does not rest on a remembered constant.
 */
describe('205 — an order placed from consolidated quote lines', () => {
  let h: BackendServerHandle;

  const place = () =>
    h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: CUSTOMER, payload: PLACEMENT });

  async function placeOk(): Promise<string> {
    const res = await whenOrderCreatedSettled(h, () => place());
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  const orderLines = async (orderId: string) => {
    const em = h.em();
    em.clear();
    const items = await em.find(OrderItem, { orderId }, { filters: false, orderBy: { position: 'asc', createdAt: 'asc' } });
    return items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      unitPrice: Number(item.unitPrice),
      priceSource: item.priceSource ?? null,
    }));
  };

  const orderRow = async (orderId: string) => {
    const em = h.em();
    em.clear();
    return em.findOneOrFail(Order, { id: orderId }, { filters: false });
  };

  const quoteStatus = async (id: string) => {
    const em = h.em();
    em.clear();
    return (await em.findOneOrFail(QuoteRequest, { id }, { filters: false })).status;
  };

  /** Accept `items`, switch consolidation to `consolidate`, and convert into the buyer's basket. */
  async function seeded(items: MultiLineQuoteItem[], consolidate: boolean): Promise<{ quoteId: string; cartId: string }> {
    const quoteId = await acceptedMultiLineQuote(h, { items });
    await setConsolidation(h, consolidate);
    const cartId = await convertQuoteRequestToCart(h, quoteId);
    return { quoteId, cartId };
  }

  const xFiveAndThree: MultiLineQuoteItem[] = [
    { productId: X, quantity: 5, agreedUnitPrice: 10 },
    { productId: X, quantity: 3, agreedUnitPrice: 10 },
  ];

  /** Change the basket's only line of `productId` to `quantity`, and answer its stored price and source. */
  async function changeQuantity(cartId: string, productId: string, quantity: number) {
    const em = h.em();
    em.clear();
    const line = await em.findOneOrFail(CartItem, { cartId, productId }, { filters: false });
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/cart/items/${line.id}`,
      cookies: CUSTOMER,
      payload: { quantity },
    });
    expect(res.statusCode, res.body).toBe(200);
    em.clear();
    const after = await em.findOneOrFail(CartItem, { id: line.id }, { filters: false });
    return { unitPrice: Number(after.unitPrice), priceSource: after.priceSource ?? null };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    if ((await em.count(StockLevel, { productId: Y }, { filters: false })) === 0) {
      em.create(StockLevel, { productId: Y, warehouseId: '00000000-0000-4000-8000-00000000d017', onHand: 100, reserved: 0 });
      await em.flush();
    }
    await topUpStock(em, [X, Y]);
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

  it('placed unchanged: one line X×8 at 10, the order names the quote, and the quote completes (US1-3, FR-015, SC-001)', async () => {
    const { quoteId } = await seeded(xFiveAndThree, true);
    const orderId = await placeOk();
    expect(await orderLines(orderId)).toEqual([{ productId: X, quantity: 8, unitPrice: 10, priceSource: 'agreed' }]);
    expect((await orderRow(orderId)).sourceQuoteRequestId).toBe(quoteId);
    await expect.poll(() => quoteStatus(quoteId), { timeout: 10_000 }).toBe('Completed');
  });

  it('changed to 7, the merged line leaves the agreement exactly as an unmerged line moved off its quantity (US1-4, FR-016)', async () => {
    // Control: one quote line X×8 at 10, unmerged, moved to 7.
    const control = await seeded([{ productId: X, quantity: 8, agreedUnitPrice: 10 }], false);
    const controlBasket = await changeQuantity(control.cartId, X, 7);
    const controlOrder = await orderLines(await placeOk());

    await h
      .em()
      .getConnection()
      .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
        TEST_CUSTOMER_ID,
      ]);

    const merged = await seeded(xFiveAndThree, true);
    expect((await basketLines(h, merged.cartId)).map((l) => [l.quantity, l.agreedQuantity])).toEqual([[8, 8]]);
    const mergedBasket = await changeQuantity(merged.cartId, X, 7);
    const mergedOrder = await orderLines(await placeOk());

    expect(mergedBasket).toEqual(controlBasket);
    expect(mergedBasket.priceSource).not.toBe('agreed');
    expect(mergedOrder).toEqual(controlOrder);
    expect(mergedOrder[0]!.priceSource).not.toBe('agreed');
  });

  it('a lapsed validity after seeding refuses the merged line as it refuses unmerged ones (FR-017, #167)', async () => {
    const refusalAfterLapse = async (consolidate: boolean) => {
      const { quoteId, cartId } = await seeded(xFiveAndThree, consolidate);
      // The merged case really is merged (and the control is not), before the quote lapses.
      expect((await basketLines(h, cartId)).map((l) => [l.quantity, l.agreedQuantity])).toEqual(
        consolidate
          ? [[8, 8]]
          : [
              [5, 5],
              [3, 3],
            ],
      );
      await h
        .em()
        .getConnection()
        .execute(`update "quote_requests" set "expires_at" = now() - interval '1 minute' where "id" = ?`, [quoteId]);
      const res = await place();
      expect(res.statusCode, res.body).toBe(410);
      expect(await quoteStatus(quoteId)).toBe('Approved');
      // Everything but the request's own id.
      const { requestId: _requestId, ...error } = (res.json() as { error: { code: string; requestId?: string } }).error;
      return error;
    };
    const unmerged = await refusalAfterLapse(false);
    await h
      .em()
      .getConnection()
      .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
        TEST_CUSTOMER_ID,
      ]);
    const merged = await refusalAfterLapse(true);
    expect(merged.code).toBe(ERROR_CODES.QUOTE_VALIDITY_ENDED);
    expect(merged).toEqual(unmerged);
  });

  it('rounding: X×1 + X×1 at 0.0050 is one line X×2 netting 0.01 when on, two lines netting 0.02 when off (Q-4, FR-019)', async () => {
    // A second, ordinary line keeps the order's amount well above any minimum or zero-amount rule
    // (analyze A6); it is a key of its own and merges with nothing.
    const items: MultiLineQuoteItem[] = [
      { productId: X, quantity: 1, agreedUnitPrice: 0.005 },
      { productId: X, quantity: 1, agreedUnitPrice: 0.005 },
      { productId: Y, quantity: 1, agreedUnitPrice: 40 },
    ];
    // `order_items` stores no per-line net, only `lineTotal`: the line's own gross,
    // `round(net × (1 + rate))`, rounded once per line (`order-money.ts`). Read as stored, it shows
    // one rounding for the merged line against one per line off; the subtotal is the nets' sum.
    // The test channel carries no tax rate, so the stored gross equals the rounded net here.
    const subtotalAndLines = async (orderId: string) => {
      const em = h.em();
      em.clear();
      const items = await em.find(OrderItem, { orderId, productId: X }, { filters: false, orderBy: { position: 'asc', createdAt: 'asc' } });
      return {
        subtotal: Number((await orderRow(orderId)).subtotal),
        xLineTotals: items.map((item) => Number(item.lineTotal)),
        xLines: items.map((item) => [item.quantity, Number(item.unitPrice)]),
      };
    };

    await seeded(items, true);
    const on = await subtotalAndLines(await placeOk());
    expect(on.xLines).toEqual([[2, 0.005]]);
    expect(on.xLineTotals).toEqual([0.01]);
    expect(on.subtotal).toBe(40.01);

    await h
      .em()
      .getConnection()
      .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
        TEST_CUSTOMER_ID,
      ]);
    await seeded(items, false);
    const off = await subtotalAndLines(await placeOk());
    expect(off.xLines).toEqual([
      [1, 0.005],
      [1, 0.005],
    ]);
    expect(off.xLineTotals).toEqual([0.01, 0.01]);
    expect(off.subtotal).toBe(40.02);
  });
});
