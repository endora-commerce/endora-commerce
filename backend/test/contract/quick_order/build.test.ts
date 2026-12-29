import { Cart, CartItem, PriceDisplayModeOverride } from '../../helpers/package-entities.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  QUICK_ORDER_BUILD_MAX_ITEMS,
  QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS,
  quickOrderBuildResponseSchema,
} from '@endora-commerce/contracts';
import {
  buyerChannelIds,
  createMinimumProduct,
  minimumFixtureRun,
  type MinimumProductFixture,
} from '../../helpers/order-minimum-fixture.js';
import { cartWritePortOf } from '../../helpers/orders-neighbour-ports.js';
import { removeBasePriceSql } from '../../helpers/price-book-sql.js';
import { clearProductScopes, setChannelAudience } from '../../helpers/product-scope-fixture.js';

import exceljs from 'exceljs';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

import { OTHER_TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { withModuleOff } from '../../helpers/off-state.js';


/**
 * Feature 039 (US1) — quick-order Excel import + build to Cart / Quote Request.
 *
 * Seed SKUs come from the seed-catalog fixture (EXAMPLE-SIMPLE-001 /
 * EXAMPLE-BLUE-002). The `stub-customer-session` actor belongs to
 * TEST_ORGANIZATION, so the build → quote_request path is exercised too.
 */

const COOKIE = { b2b_session: 'stub-customer-session' };
const SIMPLE_SKU = 'EXAMPLE-SIMPLE-001';
const BLUE_SKU = 'EXAMPLE-BLUE-002';

async function xlsxBase64(rows: Array<Array<string | number>>): Promise<string> {
  const workbook = new exceljs.Workbook();
  const sheet = workbook.addWorksheet('Sheet1');
  for (const row of rows) sheet.addRow(row);
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer).toString('base64');
}

describe('Quick-order Excel import + build', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('imports an .xlsx file and recognizes valid rows', async () => {
    const contentBase64 = await xlsxBase64([
      ['sku', 'quantity'],
      [SIMPLE_SKU, 3],
      ['NOT-A-REAL-SKU', 2],
    ]);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/import',
      cookies: COOKIE,
      payload: { file: { filename: 'order.xlsx', contentBase64 } },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      data: {
        recognized: Array<{ sku: string; quantity: number }>;
        rejected: Array<{ reason: string }>;
        summary: { recognizedCount: number; rejectedCount: number };
      };
    };
    expect(body.data.recognized).toHaveLength(1);
    expect(body.data.recognized[0]?.sku).toBe(SIMPLE_SKU);
    expect(body.data.recognized[0]?.quantity).toBe(3);
    expect(body.data.rejected[0]?.reason).toBe('product_not_found');
    expect(body.data.summary.recognizedCount).toBe(1);
  });

  it('builds a Cart from recognized lines', async () => {
    // Stock is not the subject: the second seed product has none recorded.
    await h.em().getConnection().execute(`update products set manage_stock = false where sku = ?`, [BLUE_SKU]);
    // Resolve the seed product ids via an import first.
    const importRes = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/import',
      cookies: COOKIE,
      payload: { csv: `sku,quantity\n${SIMPLE_SKU},2\n${BLUE_SKU},1` },
    });
    const recognized = (importRes.json() as { data: { recognized: Array<{ productId: string; variantId: string | null; quantity: number }> } })
      .data.recognized;
    expect(recognized.length).toBe(2);

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/build',
      cookies: COOKIE,
      payload: {
        target: 'cart',
        items: recognized.map((r) => ({
          productId: r.productId,
          variantId: r.variantId,
          quantity: r.quantity,
        })),
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { target: string; cartId: string; checkoutUrl: string } };
    expect(body.data.target).toBe('cart');
    expect(body.data.cartId).toBeTruthy();
    expect(body.data.checkoutUrl).toContain(body.data.cartId);

    // The cart for this customer now carries the imported lines.
    const em = h.em();
    const cart = await em.findOne(Cart, { customerAccountId: TEST_CUSTOMER_ID, status: 'active' });
    expect(cart).not.toBeNull();
    const items = await em.find(CartItem, { cartId: cart!.id });
    expect(items.length).toBeGreaterThanOrEqual(2);
  });

  it('builds a Quote Request from recognized lines', async () => {
    const importRes = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/import',
      cookies: COOKIE,
      payload: { csv: `sku,quantity\n${SIMPLE_SKU},4` },
    });
    const recognized = (importRes.json() as { data: { recognized: Array<{ productId: string; variantId: string | null; quantity: number }> } })
      .data.recognized;

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/build',
      cookies: COOKIE,
      payload: {
        target: 'quote_request',
        items: recognized.map((r) => ({
          productId: r.productId,
          variantId: r.variantId,
          quantity: r.quantity,
        })),
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { target: string; quoteRequestId: string } };
    expect(body.data.target).toBe('quote_request');
    expect(body.data.quoteRequestId).toBeTruthy();
  });

  /**
   * Feature 155, Phase 9 (T067) — the buyer's build judges the batch with the
   * cart and reports the lines below a minimum; the preview judges the file
   * (US4 #1, #1b, #16, #17; FR-011, FR-035, FR-038; threats F1, F4).
   *
   * A: simple, minimum 10. D: simple, no minimum. H: minimum 10, published on
   * no channel — hidden from every buyer request **by channel assortment**. The
   * buyer's basket is closed before every case, so each one starts from an
   * empty cart.
   *
   * Feature 194 adds G: minimum 10, in every buyer channel's assortment but
   * hidden **by audience** (restricted to another Organization on those
   * channels); X: archived; Q: sold on request only (no price, display mode
   * `none`); P: no price at all.
   */
  describe('155 — order minimums', () => {
    const RUN = minimumFixtureRun();
    let A: MinimumProductFixture;
    let D: MinimumProductFixture;
    let H: MinimumProductFixture;
    let G: MinimumProductFixture;
    let X: MinimumProductFixture;
    let Q: MinimumProductFixture;
    let P: MinimumProductFixture;

    interface BuildBody {
      data: {
        target: string;
        cartId?: string;
        addedCount?: number;
        rejected?: Array<{
          index: number;
          productId: string;
          variantId: string | null;
          quantity: number;
          productName?: string;
          reason: string;
          kind?: string;
          minimum?: number;
          code?: string;
        }>;
      };
    }
    interface ErrorBody {
      error: { code: string; message: string; details?: Record<string, unknown> };
    }

    beforeAll(async () => {
      const em = h.em();
      const channels = await buyerChannelIds(em);
      A = await createMinimumProduct(em, {
        manageStock: false,
        sku: `QOB-A-${RUN}`,
        nameEn: `Anchor ${RUN}`,
        namePl: `Kotwa ${RUN}`,
        minOrderQuantity: 10,
        channelIds: channels,
      });
      D = await createMinimumProduct(em, {
        manageStock: false,
        sku: `QOB-D-${RUN}`,
        nameEn: `Dowel ${RUN}`,
        namePl: `Kolek ${RUN}`,
        channelIds: channels,
      });
      H = await createMinimumProduct(em, {
        manageStock: false,
        sku: `QOB-H-${RUN}`,
        nameEn: `Hidden hinge ${RUN}`,
        namePl: `Ukryty zawias ${RUN}`,
        minOrderQuantity: 10,
        channelIds: [],
      });
      G = await createMinimumProduct(em, {
        manageStock: false,
        sku: `QOB-G-${RUN}`,
        nameEn: `Gated gasket ${RUN}`,
        namePl: `Zastrzeżona uszczelka ${RUN}`,
        minOrderQuantity: 10,
        channelIds: channels,
      });
      await setChannelAudience(em, G.id, channels, {
        visibility: 'organization_restricted',
        allowedOrganizationIds: [OTHER_TEST_ORGANIZATION_ID],
      });
      X = await createMinimumProduct(em, {
        manageStock: false,
        sku: `QOB-X-${RUN}`,
        nameEn: `Retired rivet ${RUN}`,
        namePl: `Wycofany nit ${RUN}`,
        minOrderQuantity: 10,
        channelIds: channels,
      });
      await em.getConnection().execute(`update "products" set "archived_at" = now() where "id" = ?`, [X.id]);
      Q = await createMinimumProduct(em, {
        manageStock: false,
        sku: `QOB-Q-${RUN}`,
        nameEn: `Quoted quill ${RUN}`,
        namePl: `Wyceniane pióro ${RUN}`,
        channelIds: channels,
      });
      await removeBasePriceSql(em, Q.id);
      em.create(PriceDisplayModeOverride, { scope: 'product', targetId: Q.id, mode: 'none' });
      await em.flush();
      P = await createMinimumProduct(em, {
        manageStock: false,
        sku: `QOB-P-${RUN}`,
        nameEn: `Priceless pin ${RUN}`,
        namePl: `Bezcenna szpilka ${RUN}`,
        channelIds: channels,
      });
      await removeBasePriceSql(em, P.id);
    }, 60_000);

    afterAll(async () => {
      if (!G) return;
      await clearProductScopes(h.em(), [G.id]);
      await h.em().nativeDelete(PriceDisplayModeOverride, { scope: 'product', targetId: Q.id });
    });

    beforeEach(async () => {
      await h
        .em()
        .getConnection()
        .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
          TEST_CUSTOMER_ID,
        ]);
    });

    const fixtureLines = async () => {
      const em = h.em();
      em.clear();
      const cart = await em.findOne(Cart, { customerAccountId: TEST_CUSTOMER_ID, status: 'active' }, { filters: false });
      if (!cart) return [];
      const items = await em.find(CartItem, { cartId: cart.id }, { filters: false });
      return items
        .filter((i) => [A.id, D.id, H.id, G.id, X.id, Q.id, P.id].includes(i.productId))
        .map((i) => [i.productId, i.quantity] as const);
    };

    const build = (items: Array<{ productId: string; quantity: number }>, acceptLanguage = 'en') =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/quick-order/build',
        cookies: COOKIE,
        headers: { 'accept-language': acceptLanguage },
        payload: { target: 'cart', items },
      });

    it('US4 #1 — A × 5 and D × 1 to the cart: D added, A rejected below_minimum with 10', async () => {
      const res = await build(
        [
          { productId: A.id, quantity: 5 },
          { productId: D.id, quantity: 1 },
        ],
        'pl',
      );
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as BuildBody;
      expect(body.data.addedCount).toBe(1);
      expect(body.data.rejected).toEqual([
        {
          index: 0,
          productId: A.id,
          variantId: null,
          quantity: 5,
          // Feature 174 (FR-030) — named at the basket's (channel, language): the request names
          // no channel, the system default offers en-US alone, so the Global name.
          productName: A.nameEn,
          reason: 'below_minimum',
          kind: 'pieces',
          minimum: 10,
          message: 'Poniżej minimum (10 szt.)',
        },
      ]);
      // The wire shape is the contract's: parsing strips nothing. `packagingUnitName`
      // is optional and set only on a `packaging_unit` refusal — a build line carries
      // no packaging unit today, so that case is pinned by the service's unit test.
      expect(quickOrderBuildResponseSchema.parse(body.data)).toEqual(body.data);
      expect(body.data.rejected?.[0]).not.toHaveProperty('packagingUnitName');
      expect(await fixtureLines()).toEqual([[D.id, 1]]);
    });

    it('US4 #1b — the cart holds A × 8: the preview rejects A × 5, the build adds it (total 13)', async () => {
      await cartWritePortOf(h).replaceItemsForCustomer(
        {
          customerAccountId: TEST_CUSTOMER_ID,
          organizationId: TEST_ORGANIZATION_ID,
          salesChannelId: await systemDefaultSalesChannelId(h.em()),
        },
        [{ productId: A.id, quantity: 8, unitPrice: '10.00', currency: 'PLN' }],
      );

      const preview = await h.app.inject({
        method: 'POST',
        url: '/api/v1/quick-order/import',
        cookies: COOKIE,
        payload: { csv: `sku,quantity\n${A.sku},5` },
      });
      expect(preview.statusCode, preview.body).toBe(200);
      const previewBody = preview.json() as {
        data: { recognized: unknown[]; rejected: Array<{ reason: string; minimum?: number; productTotal?: number }> };
      };
      expect(previewBody.data.recognized).toEqual([]);
      expect(previewBody.data.rejected).toEqual([
        { line: 2, raw: `${A.sku},5`, reason: 'below_minimum', minimum: 10, productTotal: 5 },
      ]);

      const res = await build([{ productId: A.id, quantity: 5 }]);
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as BuildBody).data.rejected).toEqual([]);
      const aTotal = (await fixtureLines())
        .filter(([productId]) => productId === A.id)
        .reduce((sum, [, quantity]) => sum + quantity, 0);
      expect(aTotal).toBe(13);
    });

    /** Closes the buyer's active basket, so the next build starts from an empty one. */
    const closeBasket = () =>
      h
        .em()
        .getConnection()
        .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
          TEST_CUSTOMER_ID,
        ]);

    /** A report entry without the `productId` the request echoed: what may differ between causes. */
    const withoutProductId = (entry: Record<string, unknown> | undefined) => {
      const { productId: _productId, ...rest } = entry ?? {};
      return rest;
    };

    it('US1 #2 — a product unavailable for any reason reads exactly as an unknown id; the rest is added [F1, SC-002] (feature 194, rewrites 155 US4 #16)', async () => {
      // Feature 155 US4 #16 answered this batch with the unknown id's 404 and added nothing.
      // Feature 194 keeps the property — one answer for every unavailable cause, nothing
      // disclosed — in report form: 200, D added, one identical `product_not_found` entry.
      const causes = [
        ['unknown', randomUUID()],
        ['hidden by channel assortment (H)', H.id],
        ['hidden by audience (G)', G.id],
        ['archived (X)', X.id],
      ] as const;
      const entries: Array<Record<string, unknown>> = [];
      for (const [cause, productId] of causes) {
        await closeBasket();
        const res = await build([
          { productId: D.id, quantity: 1 },
          { productId, quantity: 5 },
        ]);
        expect(res.statusCode, `${cause}: ${res.body}`).toBe(200);
        const body = res.json() as BuildBody;
        expect(quickOrderBuildResponseSchema.parse(body.data)).toEqual(body.data);
        expect(body.data.addedCount, cause).toBe(1);
        expect(body.data.rejected, cause).toEqual([
          { index: 1, productId, variantId: null, quantity: 5, reason: 'product_not_found', message: 'Product not found' },
        ]);
        for (const name of [H.nameEn, H.namePl, G.nameEn, G.namePl, X.nameEn, X.namePl]) {
          expect(res.body, cause).not.toContain(name);
        }
        expect(res.body, cause).not.toContain('minimum');
        expect(res.body, cause).not.toContain('below_minimum');
        expect(await fixtureLines(), cause).toEqual([[D.id, 1]]);
        entries.push(withoutProductId(body.data.rejected?.[0]));
      }
      for (const entry of entries.slice(1)) expect(entry).toEqual(entries[0]);
    });

    it('US1 #1/#4 — 40 lines, 2 unknown and 1 below a minimum: 37 added, 3 reported in request order [SC-001]', async () => {
      const unknownAt = new Map([
        [7, randomUUID()],
        [23, randomUUID()],
      ]);
      const items = Array.from({ length: 40 }, (_, index) => {
        if (index === 15) return { productId: A.id, quantity: 5 };
        return { productId: unknownAt.get(index) ?? D.id, quantity: 1 };
      });
      const res = await build(items);
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as BuildBody;
      expect(quickOrderBuildResponseSchema.parse(body.data)).toEqual(body.data);
      expect(body.data.addedCount).toBe(37);
      expect(body.data.rejected?.map((line) => [line.index, line.reason])).toEqual([
        [7, 'product_not_found'],
        [15, 'below_minimum'],
        [23, 'product_not_found'],
      ]);
      expect(body.data.rejected?.[1]).toMatchObject({ productId: A.id, kind: 'pieces', minimum: 10, productName: A.nameEn });
      // The 37 D lines merge into one basket line.
      expect(await fixtureLines()).toEqual([[D.id, 37]]);
    });

    it.each([
      [
        'sold on request only',
        () => Q,
        ERROR_CODES.CART_PRODUCT_QUOTE_ONLY,
        'Ten produkt jest sprzedawany wyłącznie na zapytanie, dlatego nie można dodać go do koszyka. Wyślij zapytanie ofertowe.',
      ],
      [
        'without a price',
        () => P,
        ERROR_CODES.CART_PRODUCT_UNPRICED,
        'Ten produkt nie ma ceny, dlatego nie można dodać go do koszyka.',
      ],
    ] as const)(
      'US1 #5 — a line %s is reported refused with its code, and the lines around it are added [SC-003]',
      async (_case, product, code, message) => {
        const lines = [
          { productId: D.id, quantity: 1 },
          { productId: product().id, quantity: 1 },
          { productId: A.id, quantity: 10 },
        ];
        // Issue #2143 — worded as the refusal of the same product added alone, by the code's owner.
        const res = await build(lines, 'pl');
        expect(res.statusCode, res.body).toBe(200);
        const body = res.json() as BuildBody;
        expect(quickOrderBuildResponseSchema.parse(body.data)).toEqual(body.data);
        expect(body.data.addedCount).toBe(2);
        expect(body.data.rejected).toEqual([
          { index: 1, productId: product().id, variantId: null, quantity: 1, reason: 'refused', code, message },
        ]);
        expect([...(await fixtureLines())].sort()).toEqual([[A.id, 10], [D.id, 1]].sort());
      },
    );

    it('US2 #1 — a build where no line can be added answers 200, addedCount 0, every line reported, an empty basket (OQ-1 = A)', async () => {
      const items = [
        { productId: randomUUID(), quantity: 1 },
        { productId: H.id, quantity: 5 },
      ];
      const res = await build(items);
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as BuildBody;
      expect(quickOrderBuildResponseSchema.parse(body.data)).toEqual(body.data);
      expect(body.data).toMatchObject({ target: 'cart', addedCount: 0 });
      expect(body.data.cartId).toBeTruthy();
      expect(body.data.rejected?.map((line) => [line.index, line.reason])).toEqual([
        [0, 'product_not_found'],
        [1, 'product_not_found'],
      ]);
      const em = h.em();
      em.clear();
      const cart = await em.findOne(Cart, { id: body.data.cartId! }, { filters: false });
      expect(cart).not.toBeNull();
      expect(await em.count(CartItem, { cartId: body.data.cartId! }, { filters: false })).toBe(0);
    });

    it('US2 #3 — every line below a minimum answers the same status and shape as every line unavailable', async () => {
      const res = await build([{ productId: A.id, quantity: 5 }]);
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as BuildBody;
      expect(body.data.addedCount).toBe(0);
      expect(body.data.rejected).toEqual([
        expect.objectContaining({ index: 0, productId: A.id, reason: 'below_minimum', minimum: 10 }),
      ]);
      expect(await fixtureLines()).toEqual([]);
    });

    /**
     * Feature 194 US4 #2 (FR-008) — a module the build depends on being off refuses the whole
     * request, never per line. `carts` declares itself `nonDeactivatable`, so the platform axis is
     * the one driven; `withModuleOff` asserts the flip took and restores it.
     *
     * Both builds answer `503 MODULE_DISABLED` (Constitution XVII). The buyer's is judged by
     * `carts.create`, a permission that does not exist while `carts` is off, so the target
     * module's presence is decided first — before the permission — or a switched-off module would
     * read as a missing permission (`403`).
     */
    it('US4 #2 — carts unavailable: the whole request is refused, no report, the basket unchanged', async () => {
      const items = [
        { productId: D.id, quantity: 1 },
        { productId: randomUUID(), quantity: 1 },
      ];
      const operatorBuild = () =>
        h.app.inject({
          method: 'POST',
          url: '/api/v1/admin/quick-order/build',
          cookies: { b2b_session: 'stub-admin-session' },
          payload: {
            target: 'cart',
            onBehalfOf: { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
            items,
          },
        });
      await withModuleOff('carts', 'platform-unavailable', async () => {
        const operator = await operatorBuild();
        expect(operator.statusCode, operator.body).toBe(503);
        expect((operator.json() as ErrorBody).error.code).toBe(ERROR_CODES.MODULE_DISABLED);
        expect(operator.body).not.toContain('product_not_found');

        const buyer = await build(items);
        expect(buyer.statusCode, buyer.body).toBe(503);
        expect((buyer.json() as ErrorBody).error.code).toBe(ERROR_CODES.MODULE_DISABLED);
        expect((buyer.json() as ErrorBody).error.details).toMatchObject({ module: 'carts' });
        expect(buyer.body).not.toContain('rejected');
        expect(buyer.body).not.toContain('product_not_found');
      });
      expect(await fixtureLines()).toEqual([]);
      // Positive control: the same request, carts present again, builds.
      const on = await build(items);
      expect(on.statusCode, on.body).toBe(200);
      expect((on.json() as BuildBody).data.addedCount).toBe(1);
    });

    /**
     * Feature 194 FR-008, the quote target — `quote_requests` switched off by the operator: the
     * buyer's build to a quote request answers `503 MODULE_DISABLED` naming the module, not the
     * `403` a missing `quote_requests.create` permission would give.
     */
    it('FR-008 — quote_requests deactivated: the buyer build to a quote request answers 503 MODULE_DISABLED', async () => {
      const quoteBuild = () =>
        h.app.inject({
          method: 'POST',
          url: '/api/v1/quick-order/build',
          cookies: COOKIE,
          payload: { target: 'quote_request', items: [{ productId: D.id, quantity: 1 }] },
        });
      await withModuleOff('quote_requests', 'deactivated', async () => {
        const res = await quoteBuild();
        expect(res.statusCode, res.body).toBe(503);
        expect((res.json() as ErrorBody).error.code).toBe(ERROR_CODES.MODULE_DISABLED);
        expect((res.json() as ErrorBody).error.details).toMatchObject({ module: 'quote_requests' });
      });
      // Positive control: the module back on, the same request builds.
      const on = await quoteBuild();
      expect(on.statusCode, on.body).toBe(200);
    });

    it('US4 #17 — 201 items refused 422 too_many_items, nothing added', async () => {
      const items = Array.from({ length: QUICK_ORDER_BUILD_MAX_ITEMS + 1 }, () => ({ productId: D.id, quantity: 1 }));
      const res = await build(items);
      expect(res.statusCode, res.body).toBe(422);
      const error = (res.json() as ErrorBody).error;
      expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(error.details).toMatchObject({ code: 'too_many_items', maximum: QUICK_ORDER_BUILD_MAX_ITEMS });
      expect(await fixtureLines()).toEqual([]);
    });

    // Issue #943 — a build to a quote request takes up to 1,000 items: one quote request, every line.
    it('a quote request of 1,000 items is built whole; 1,001 is refused 422 too_many_items naming 1,000', async () => {
      const quoteOf = (n: number) =>
        h.app.inject({
          method: 'POST',
          url: '/api/v1/quick-order/build',
          cookies: COOKIE,
          payload: { target: 'quote_request', items: Array.from({ length: n }, () => ({ productId: D.id, quantity: 1 })) },
        });
      const tooMany = await quoteOf(QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS + 1);
      expect(tooMany.statusCode, tooMany.body).toBe(422);
      expect((tooMany.json() as ErrorBody).error.details).toMatchObject({
        code: 'too_many_items',
        maximum: QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS,
      });

      const built = await quoteOf(QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS);
      expect(built.statusCode, built.body).toBe(200);
      const { quoteRequestId } = (built.json() as { data: { quoteRequestId: string } }).data;
      const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${quoteRequestId}`, cookies: COOKIE });
      expect(detail.statusCode, detail.body.slice(0, 300)).toBe(200);
      expect((detail.json() as { data: { items: unknown[] } }).data.items).toHaveLength(QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS);
    }, 120_000);
  });

  /**
   * Issue #943, coordinator ruling (b) — a build takes at most 200 lines, and the cart itself holds
   * at most 200 different products (`CART_MAX_LINES`). A step into a cart that already holds some
   * adds what fits; every further new product is reported `refused` with `CART_LINE_CAP_EXCEEDED`,
   * which the storefront and the on-behalf screen keep as a line still to send. A line of a product
   * already in the full cart still goes in, its quantity added.
   */
  describe('#943 — a step into a cart that already holds 50 products', () => {
    const RUN = minimumFixtureRun();
    const products: MinimumProductFixture[] = [];

    interface StepBody {
      data: { addedCount?: number; rejected?: Array<{ index: number; reason: string; code?: string }> };
    }

    beforeAll(async () => {
      const em = h.em();
      const channels = await buyerChannelIds(em);
      for (let index = 0; index < 250; index += 1) {
        products.push(
          await createMinimumProduct(em, {
            manageStock: false,
            sku: `QOS-${RUN}-${index}`,
            nameEn: `Step part ${index} ${RUN}`,
            namePl: `Część ${index} ${RUN}`,
            channelIds: channels,
          }),
        );
      }
    }, 180_000);

    beforeEach(async () => {
      await h
        .em()
        .getConnection()
        .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
          TEST_CUSTOMER_ID,
        ]);
    });

    const buildCart = async (items: Array<{ productId: string; quantity: number }>): Promise<StepBody['data']> => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/quick-order/build',
        cookies: COOKIE,
        payload: { target: 'cart', items },
      });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as StepBody;
      expect(quickOrderBuildResponseSchema.parse(body.data)).toEqual(body.data);
      return body.data;
    };

    const cartLines = async () => {
      const em = h.em();
      em.clear();
      const cart = await em.findOne(Cart, { customerAccountId: TEST_CUSTOMER_ID, status: 'active' }, { filters: false });
      return cart ? await em.find(CartItem, { cartId: cart.id }, { filters: false }) : [];
    };

    it('adds 150 and reports the other 50 refused CART_LINE_CAP_EXCEEDED; a product already in the full cart still goes in', async () => {
      const first = await buildCart(products.slice(0, 50).map((product) => ({ productId: product.id, quantity: 1 })));
      expect(first.addedCount).toBe(50);
      expect(await cartLines()).toHaveLength(50);

      const step = await buildCart(products.slice(50, 250).map((product) => ({ productId: product.id, quantity: 1 })));
      expect(step.addedCount).toBe(150);
      expect(step.rejected).toHaveLength(50);
      for (const [offset, line] of (step.rejected ?? []).entries()) {
        expect(line).toMatchObject({ index: 150 + offset, reason: 'refused', code: ERROR_CODES.CART_LINE_CAP_EXCEEDED });
      }
      expect(await cartLines()).toHaveLength(200);

      // The next step: the 50 still to send, and one product the cart already holds.
      const next = await buildCart([
        ...products.slice(200, 250).map((product) => ({ productId: product.id, quantity: 1 })),
        { productId: products[0]!.id, quantity: 2 },
      ]);
      expect(next.addedCount).toBe(1);
      expect(next.rejected?.map((line) => [line.index, line.code])).toEqual(
        Array.from({ length: 50 }, (_, index) => [index, ERROR_CODES.CART_LINE_CAP_EXCEEDED]),
      );
      const lines = await cartLines();
      expect(lines).toHaveLength(200);
      expect(lines.find((line) => line.productId === products[0]!.id)?.quantity).toBe(3);
    });
  });
});
