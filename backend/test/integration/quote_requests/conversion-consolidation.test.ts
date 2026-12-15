import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { QuoteRequestReadPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import {
  buyerChannelIds,
  createMinimumPackagingUnit,
  createMinimumProduct,
  minimumFixtureRun,
} from '../../helpers/order-minimum-fixture.js';
import { checkOutBasket, whenOrderCreatedSettled } from '../../helpers/quote-conversion.js';
import {
  acceptedMultiLineQuote,
  basketLines,
  resetConsolidation,
  setConsolidation,
} from '../../helpers/quote-consolidation.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const X = SEED_PRODUCT_101_ID;
const Y = SEED_PRODUCT_102_ID;
const Z = SEED_PRODUCT_103_ID;

/**
 * `specs/205-quote-conversion-line-consolidation/` US1, US3-1, US4-2 — with
 * `quote_requests.consolidate_lines_on_conversion` on, both conversions of an accepted quote (the
 * buyer's *convert to order* and the operator's *prepare customer basket*) seed one basket line per
 * product, variant, agreed price and currency; with it off (the default) nothing changes.
 *
 * Every quote is walked through the buyer's and the operator's routes; only the refusals' causes
 * (an unpriced line, an archived product, a lapsed validity) are written by hand, as the files that
 * own those refusals do.
 */
describe('205 — quote conversion consolidates lines of one product at one price', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  let boxed = { productId: '', boxId: '' };
  let archivable = '';

  const sql = <T extends object>(query: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(query, params);

  const convert = (id: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${id}/convert-to-order`, cookies: CUSTOMER, payload: {} });

  const prepare = (id: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${id}/prepare-customer-basket`, cookies: ADMIN, payload: {} });

  async function convertOk(id: string): Promise<string> {
    const res = await convert(id);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { cartId: string } }).data.cartId;
  }

  async function prepareOk(id: string): Promise<{ cartId: string; customerAccountId: string; itemCount: number }> {
    const res = await prepare(id);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { cartId: string; customerAccountId: string; itemCount: number } }).data;
  }

  /** `[productId, quantity, Number(unitPrice)]` per basket line, in the basket's order. */
  const shapeOf = async (cartId: string) =>
    (await basketLines(h, cartId)).map((line) => [line.productId, line.quantity, Number(line.unitPrice)]);

  const lastAudit = async (quoteId: string, action: string) => {
    const rows = await sql<{ state_after: Record<string, unknown> }>(
      `select "state_after" from "audit_log_entries" where "object_id" = ? and "action" = ? order by "acted_at" desc, "id" desc limit 1`,
      [quoteId, action],
    );
    expect(rows, `no ${action} audit entry for ${quoteId}`).toHaveLength(1);
    return rows[0]!.state_after;
  };

  const twoLinesOfX = () =>
    acceptedMultiLineQuote(h, {
      items: [
        { productId: X, quantity: 5, agreedUnitPrice: 10 },
        { productId: X, quantity: 3, agreedUnitPrice: 10 },
      ],
    });

  /** Every active basket line the test buyer holds, on any channel. */
  const allBasketLines = () => basketLines(h, { customerAccountId: TEST_CUSTOMER_ID });

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    await topUpStock(em, [X]);
    const channels = await buyerChannelIds(em);
    const product = await createMinimumProduct(em, {
      sku: `S205-BOX-${RUN}`,
      nameEn: `Boxed ${RUN}`,
      namePl: `Pudełkowy ${RUN}`,
      channelIds: channels,
    });
    boxed = {
      productId: product.id,
      boxId: await createMinimumPackagingUnit(em, { productId: product.id, name: `Box of 4 ${RUN}`, baseQuantity: 4 }),
    };
    archivable = (
      await createMinimumProduct(em, { sku: `S205-ARCH-${RUN}`, nameEn: `Archivable ${RUN}`, namePl: `Archiwalny ${RUN}`, channelIds: channels })
    ).id;
  }, 120_000);

  afterEach(async () => {
    await resetConsolidation(h);
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`update "products" set "archived_at" = null where "id" = ?`, [archivable]);
    await resetConsolidation(h);
    await teardownBackendServer(h);
  });

  describe('on', () => {
    it('the buyer’s conversion seeds X×5 + X×3 at one price as one line X×8, agreed for 8 (US1-1, FR-010, FR-011)', async () => {
      await setConsolidation(h, true);
      const cartId = await convertOk(await twoLinesOfX());
      const lines = await basketLines(h, cartId);
      expect(lines.map((l) => [l.productId, l.quantity, Number(l.unitPrice), l.agreedQuantity])).toEqual([[X, 8, 10, 8]]);
    });

    it('208 (FR-004, A-13) — two lines differing only in their descriptions still merge, and no description reaches the basket', async () => {
      await setConsolidation(h, true);
      const id = await acceptedMultiLineQuote(h, {
        items: [
          { productId: X, quantity: 5, agreedUnitPrice: 10, lineDescription: 'S208 matt' },
          { productId: X, quantity: 3, agreedUnitPrice: 10, lineDescription: 'S208 gloss' },
        ],
      });
      const stored = await sql<{ line_description: string | null }>(
        `select "line_description" from "quote_request_items" where "quote_request_id" = ? order by "line_description"`,
        [id],
      );
      expect(stored.map((row) => row.line_description)).toEqual(['S208 gloss', 'S208 matt']);
      const cartId = await convertOk(id);
      expect(await shapeOf(cartId)).toEqual([[X, 8, 10]]);
      const basket = await sql<Record<string, unknown>>(`select * from "cart_items" where "cart_id" = ?`, [cartId]);
      expect(JSON.stringify(basket)).not.toContain('S208');
    });

    it('the operator’s prepare seeds the same one line, and answers itemCount 1 (US1-2, FR-030)', async () => {
      await setConsolidation(h, true);
      const prepared = await prepareOk(await twoLinesOfX());
      expect(prepared.itemCount).toBe(1);
      expect(prepared.customerAccountId).toBe(TEST_CUSTOMER_ID);
      expect(await shapeOf(prepared.cartId)).toEqual([[X, 8, 10]]);
      expect((await basketLines(h, prepared.cartId))[0]!.agreedQuantity).toBe(8);
    });

    it('X×5 @10 and X×3 @9.50 stay two lines, nothing refused (US1-6, FR-012)', async () => {
      await setConsolidation(h, true);
      const id = await acceptedMultiLineQuote(h, {
        items: [
          { productId: X, quantity: 5, agreedUnitPrice: 10 },
          { productId: X, quantity: 3, agreedUnitPrice: 9.5 },
        ],
      });
      expect(await shapeOf(await convertOk(id))).toEqual([
        [X, 5, 10],
        [X, 3, 9.5],
      ]);
    });

    it('three lines of one key become one, X×9 (US1-8)', async () => {
      await setConsolidation(h, true);
      const id = await acceptedMultiLineQuote(h, {
        items: [
          { productId: X, quantity: 2, agreedUnitPrice: 10 },
          { productId: X, quantity: 3, agreedUnitPrice: 10 },
          { productId: X, quantity: 4, agreedUnitPrice: 10 },
        ],
      });
      expect(await shapeOf(await convertOk(id))).toEqual([[X, 9, 10]]);
    });

    it('pieces and boxes of one product merge in base pieces: 5 + 2 boxes of 4 → 13, no unit on the line (US1-9, Q-2)', async () => {
      await setConsolidation(h, true);
      const id = await acceptedMultiLineQuote(h, {
        items: [
          { productId: boxed.productId, quantity: 5, agreedUnitPrice: 10 },
          { productId: boxed.productId, quantity: 8, agreedUnitPrice: 10, packagingUnitId: boxed.boxId },
        ],
      });
      // The quote holds the box line as a box line: the merge is the conversion's, not the quote's.
      const [quoteBoxLine] = await sql<{ packaging_unit_id: string | null }>(
        `select "packaging_unit_id" from "quote_request_items" where "quote_request_id" = ? and "quantity" = 8`,
        [id],
      );
      expect(quoteBoxLine?.packaging_unit_id).toBe(boxed.boxId);

      const lines = await basketLines(h, await convertOk(id));
      expect(lines.map((l) => [l.productId, l.quantity, Number(l.unitPrice), l.packagingUnitId])).toEqual([
        [boxed.productId, 13, 10, null],
      ]);
    });

    it('the basket keeps the quote’s order, a merged line at its first line’s place (FR-013, US2-4)', async () => {
      await setConsolidation(h, true);
      const id = await acceptedMultiLineQuote(h, {
        groups: [
          { key: 'a', name: 'Floor A' },
          { key: 'b', name: 'Floor B' },
        ],
        items: [
          { productId: X, quantity: 5, agreedUnitPrice: 10, groupKey: 'a' },
          { productId: Y, quantity: 2, agreedUnitPrice: 4, groupKey: 'a' },
          { productId: X, quantity: 3, agreedUnitPrice: 10, groupKey: 'b' },
          { productId: Z, quantity: 1, agreedUnitPrice: 6, groupKey: 'b' },
        ],
      });
      expect(await shapeOf(await convertOk(id))).toEqual([
        [X, 8, 10],
        [Y, 2, 4],
        [Z, 1, 6],
      ]);
    });

    describe('refusals are unchanged, and leave the basket as it was (FR-018)', () => {
      /** A basket holding one line before the refused conversion. */
      async function seededBasket(): Promise<Awaited<ReturnType<typeof allBasketLines>>> {
        await convertOk(
          await acceptedMultiLineQuote(h, { items: [{ productId: Y, quantity: 1, agreedUnitPrice: 4 }] }),
        );
        const before = await allBasketLines();
        expect(before.length).toBeGreaterThan(0);
        return before;
      }

      it('an unpriced line: 409 QUOTE_INCOMPLETE', async () => {
        await setConsolidation(h, true);
        const id = await twoLinesOfX();
        await sql(
          `update "quote_request_items" set "agreed_unit_price" = null where "id" = (select "id" from "quote_request_items" where "quote_request_id" = ? and "quantity" = 3)`,
          [id],
        );
        const before = await seededBasket();
        for (const res of [await convert(id), await prepare(id)]) {
          expect(res.statusCode, res.body).toBe(409);
          expect((res.json() as { error: { code: string } }).error.code).toBe('QUOTE_INCOMPLETE');
        }
        expect(await allBasketLines()).toEqual(before);
      });

      it('an archived product: 409 PRODUCT_NOT_FOUND', async () => {
        await setConsolidation(h, true);
        const id = await acceptedMultiLineQuote(h, {
          items: [
            { productId: archivable, quantity: 5, agreedUnitPrice: 10 },
            { productId: archivable, quantity: 3, agreedUnitPrice: 10 },
          ],
        });
        const before = await seededBasket();
        await sql(`update "products" set "archived_at" = now() where "id" = ?`, [archivable]);
        try {
          for (const res of [await convert(id), await prepare(id)]) {
            expect(res.statusCode, res.body).toBe(409);
            expect((res.json() as { error: { code: string } }).error.code).toBe('PRODUCT_NOT_FOUND');
          }
          expect(await allBasketLines()).toEqual(before);
        } finally {
          await sql(`update "products" set "archived_at" = null where "id" = ?`, [archivable]);
        }
      });

      it('a lapsed validity: 410 QUOTE_VALIDITY_ENDED', async () => {
        await setConsolidation(h, true);
        const id = await twoLinesOfX();
        const before = await seededBasket();
        await sql(`update "quote_requests" set "expires_at" = now() - interval '1 day' where "id" = ?`, [id]);
        for (const res of [await convert(id), await prepare(id)]) {
          expect(res.statusCode, res.body).toBe(410);
          expect((res.json() as { error: { code: string } }).error.code).toBe('QUOTE_VALIDITY_ENDED');
        }
        expect(await allBasketLines()).toEqual(before);
      });
    });
  });

  describe('off (the default)', () => {
    it('X×5 + X×3 stay two lines for the buyer and for the operator (US3-1, FR-020)', async () => {
      const forBuyer = await convertOk(await twoLinesOfX());
      expect(await shapeOf(forBuyer)).toEqual([
        [X, 5, 10],
        [X, 3, 10],
      ]);
      const prepared = await prepareOk(await twoLinesOfX());
      expect(prepared.itemCount).toBe(2);
      expect(await shapeOf(prepared.cartId)).toEqual([
        [X, 5, 10],
        [X, 3, 10],
      ]);
    });
  });

  describe('audit (FR-030)', () => {
    it('both conversions record the basket lines, the quote lines and the switch', async () => {
      await setConsolidation(h, true);
      const onBuyer = await twoLinesOfX();
      const onBuyerCart = await convertOk(onBuyer);
      expect(await lastAudit(onBuyer, 'quote_request.convert_to_order')).toEqual({
        cartId: onBuyerCart,
        itemCount: 1,
        quoteLineCount: 2,
        consolidateLines: true,
      });
      const onAdmin = await twoLinesOfX();
      const onAdminCart = (await prepareOk(onAdmin)).cartId;
      expect(await lastAudit(onAdmin, 'quote_request.prepare_customer_basket')).toEqual({
        cartId: onAdminCart,
        itemCount: 1,
        quoteLineCount: 2,
        consolidateLines: true,
      });

      await setConsolidation(h, false);
      const offBuyer = await twoLinesOfX();
      const offBuyerCart = await convertOk(offBuyer);
      expect(await lastAudit(offBuyer, 'quote_request.convert_to_order')).toEqual({
        cartId: offBuyerCart,
        itemCount: 2,
        quoteLineCount: 2,
        consolidateLines: false,
      });
      const offAdmin = await twoLinesOfX();
      const offAdminCart = (await prepareOk(offAdmin)).cartId;
      expect(await lastAudit(offAdmin, 'quote_request.prepare_customer_basket')).toEqual({
        cartId: offAdminCart,
        itemCount: 2,
        quoteLineCount: 2,
        consolidateLines: false,
      });
    });
  });

  describe('when it applies', () => {
    it('switched on after seeding, the basket keeps two lines and they are ordered as two (US4-2, FR-023)', async () => {
      const cartId = await convertOk(await twoLinesOfX());
      await setConsolidation(h, true);
      expect(await shapeOf(cartId)).toEqual([
        [X, 5, 10],
        [X, 3, 10],
      ]);
      const placed = await whenOrderCreatedSettled(h, () => checkOutBasket(h));
      const order = await h.app.inject({ method: 'GET', url: `/api/v1/orders/${placed.id}`, cookies: CUSTOMER });
      expect(order.statusCode, order.body).toBe(200);
      const items = (order.json() as { data: { items: Array<{ productId: string; quantity: number }> } }).data.items;
      expect(items.map((item) => [item.productId, item.quantity])).toEqual([
        [X, 5],
        [X, 3],
      ]);
    });

    it('a conversion after the switch goes off replaces a merged basket with two lines (re-conversion)', async () => {
      const id = await twoLinesOfX();
      await setConsolidation(h, true);
      const prepared = await prepareOk(id);
      expect(await shapeOf(prepared.cartId)).toEqual([[X, 8, 10]]);
      await setConsolidation(h, false);
      expect(await shapeOf(await convertOk(id))).toEqual([
        [X, 5, 10],
        [X, 3, 10],
      ]);
    });
  });

  it('the quote itself never consolidates: buyer, operator and the read port still see two lines (FR-021, D5)', async () => {
    await setConsolidation(h, true);
    const id = await twoLinesOfX();
    expect(await shapeOf(await convertOk(id))).toEqual([[X, 8, 10]]);

    const pairs = (items: Array<{ productId: string; quantity: number }>) =>
      items.map((item) => [item.productId, item.quantity]);
    const asBuyer = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: CUSTOMER });
    expect(asBuyer.statusCode, asBuyer.body).toBe(200);
    expect(pairs((asBuyer.json() as { data: { items: Array<{ productId: string; quantity: number }> } }).data.items)).toEqual([
      [X, 5],
      [X, 3],
    ]);
    const asAdmin = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${id}`, cookies: ADMIN });
    expect(asAdmin.statusCode, asAdmin.body).toBe(200);
    expect(pairs((asAdmin.json() as { data: { items: Array<{ productId: string; quantity: number }> } }).data.items)).toEqual([
      [X, 5],
      [X, 3],
    ]);
    const port = h.container.resolve('quoteRequestReadPort') as QuoteRequestReadPort;
    expect(pairs(await port.listItems(id))).toEqual([
      [X, 5],
      [X, 3],
    ]);
  });
});
