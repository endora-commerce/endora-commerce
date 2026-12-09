import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Product } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import { setProductMinimum } from '../../helpers/order-minimum-fixture.js';
import { checkOutBasket, convertQuoteRequestToCart } from '../../helpers/quote-conversion.js';
import {
  acceptedMultiLineQuote,
  basketLines,
  resetConsolidation,
  setConsolidation,
} from '../../helpers/quote-consolidation.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const A = SEED_PRODUCT_101_ID;

interface CartViewLine {
  id: string;
  productId: string;
  quantity: number;
  belowMinimum?: { kind: string; minimum: number } | null;
}

/**
 * `specs/205-quote-conversion-line-consolidation/` FR-016 (US1-5) — a merged basket line is exempt
 * from the catalogue minimum exactly while it stands at its summed agreed quantity, as any
 * quote-seeded line is (feature 155, FR-028), against unchanged `carts` code.
 *
 * A (the seeded product 101) has a minimum of 10. Its two quotes, X×5 + X×3 each, are accepted in
 * `beforeAll` before the minimum is set — negotiated before the rule existed, as
 * `quote-seeded-exemption.test.ts` does — so the merged A × 8 meets the minimum only through the
 * quote's exemption. The minimum is restored afterwards.
 */
describe('205 — a consolidated quote line keeps the minimum exemption while unchanged [integration]', () => {
  let h: BackendServerHandle;
  let previousMinimumOfA: number | null = null;
  const quotes = { places: '', changed: '' };

  const fiveAndThree = () =>
    acceptedMultiLineQuote(h, {
      items: [
        { productId: A, quantity: 5, agreedUnitPrice: 11.25 },
        { productId: A, quantity: 3, agreedUnitPrice: 11.25 },
      ],
    });

  async function viewLines(): Promise<CartViewLine[]> {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: CUSTOMER });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { items: CartViewLine[] } }).data.items;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    await topUpStock(em, [A]);
    previousMinimumOfA = (await em.findOneOrFail(Product, { id: A }, { filters: false })).minOrderQuantity ?? null;
    await setProductMinimum(em, A, null);
    quotes.places = await fiveAndThree();
    quotes.changed = await fiveAndThree();
    await setProductMinimum(em, A, 10);
    await setConsolidation(h, true);
  }, 120_000);

  afterAll(async () => {
    if (!h) return;
    try {
      await resetConsolidation(h);
    } finally {
      try {
        await setProductMinimum(h.em(), A, previousMinimumOfA);
      } finally {
        await teardownBackendServer(h);
      }
    }
  });

  it('A×5 + A×3 merge to A×8 (min 10): no minimum violation, and the order is placed (US1-5)', async () => {
    const cartId = await convertQuoteRequestToCart(h, quotes.places);
    expect((await basketLines(h, cartId)).map((l) => [l.productId, l.quantity, l.agreedQuantity])).toEqual([[A, 8, 8]]);
    expect((await viewLines()).map((l) => [l.productId, l.belowMinimum ?? null])).toEqual([[A, null]]);
    expect((await checkOutBasket(h)).id).toBeTruthy();
  });

  it('changed to 7, the minimum applies again: the edit is refused below 10', async () => {
    await h
      .em()
      .getConnection()
      .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
        TEST_CUSTOMER_ID,
      ]);
    const cartId = await convertQuoteRequestToCart(h, quotes.changed);
    const [line] = await viewLines();
    expect(line?.quantity).toBe(8);
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/cart/items/${line!.id}`,
      cookies: CUSTOMER,
      headers: { 'content-type': 'application/json', 'accept-language': 'en' },
      payload: { quantity: 7 },
    });
    expect(res.statusCode, res.body).toBe(422);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.PRODUCT_BELOW_MINIMUM_QUANTITY);
    expect((await basketLines(h, cartId)).map((l) => l.quantity)).toEqual([8]);
  });
});
