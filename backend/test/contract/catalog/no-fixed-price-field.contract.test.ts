import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminProductNoFixedPriceSchema, quoteRequestSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, tier, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { ADMIN, call, flagsOf, roleWith, settleFlags, type TestRole } from '../../integration/product_visibility_rules/fixtures.js';

const PRODUCTS = '/api/v1/admin/catalog/products';
const QR = '/api/v1/admin/quote-requests';
const CUSTOMER = { b2b_session: 'stub-customer-session' } as const;

interface Line {
  id: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  agreedUnitPrice: number | null;
  noFixedPrice?: true;
}
interface Quote {
  id: string;
  version: number;
  items: Line[];
}
interface Answer {
  status: number;
  raw: string;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
}

/**
 * `specs/202-product-visibility-rules/` T085 (FR-043, M7, OQ-12, SC-003; research R-23 decision 4) —
 * the "no fixed price" marker as the admin API answers it.
 *
 * The catalogue is `visibility-lines-fixture.ts`'s, with a second category, **EUR ≥ 0**, mapped to
 * the marker operator's role, and two EUR prices set to 0:
 *
 *  - `101` — EUR 5: visible, no marker;
 *  - `103` — EUR 0: visible only through "≥ 0" at price 0 — marked;
 *  - the configurable product — red variant EUR 0, blue unpriced: visible through red at 0 — marked,
 *    and a quote line on the red variant is marked;
 *  - `102` — no EUR price: hidden.
 *
 * The catalog marker comes from the flags (rebuilt after the price change); the quote line marker is
 * read live. The marker never reaches an unrestricted caller — the platform administrator, or a role
 * left unmapped without `rfqs:handle` — nor a customer, nor anyone while the module is off.
 */
describe('noFixedPrice on admin catalog products and admin quote lines (spec 202, T085)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  /** Mapped to "EUR ≥ 0"; holds `rfqs:handle` and `catalog:read`. */
  let marker: TestRole;
  /** Unmapped, `catalog:read` only: unrestricted (FR-024). */
  let viewer: TestRole;
  let sku103: string;

  const inject = async (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    cookies: Record<string, string>,
    payload?: unknown,
    version?: number,
  ): Promise<Answer> => {
    const res = await h.app.inject({
      method,
      url,
      cookies,
      ...(payload !== undefined ? { payload: payload as never } : {}),
      ...(version !== undefined ? { headers: { 'if-match': `"${version}"` } } : {}),
    });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null };
  };
  const ok = (answer: Answer, status = 200): Answer => {
    expect(answer.status, answer.raw).toBe(status);
    return answer;
  };
  const rowOf = (rows: Array<{ id: string }>, id: string) => {
    const row = rows.find((r) => r.id === id);
    if (!row) throw new Error(`no row ${id} in the list`);
    return row as { id: string; noFixedPrice?: true };
  };
  const lineOf = (quote: Quote, productId: string, variantId: string | null = null): Line => {
    const line = quote.items.find((l) => l.productId === productId && (l.variantId ?? null) === variantId);
    if (!line) throw new Error(`no line ${productId}/${variantId}`);
    return line;
  };
  /** The marker on the three lines of {@link createdQuote}: 103 and the red variant, never 101. */
  const expectMarkedLines = (quote: Quote) => {
    expect(lineOf(quote, SEED_PRODUCT_101_ID)).not.toHaveProperty('noFixedPrice');
    expect(lineOf(quote, SEED_PRODUCT_103_ID).noFixedPrice).toBe(true);
    expect(lineOf(quote, fx.cfg.id, fx.cfg.red).noFixedPrice).toBe(true);
  };
  const rebuildFlags = async () => {
    await flagsOf(h).requestRebuild(['EUR']);
    await settleFlags(h);
  };
  const createdQuote = async (cookies: Record<string, string>): Promise<Answer> =>
    inject('POST', QR, cookies, {
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      items: [
        { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 4 },
        // Priced above 0 by the operator: the marker is the product fact, whatever the agreed price.
        { productId: SEED_PRODUCT_103_ID, quantity: 1, agreedUnitPrice: 50 },
        { productId: fx.cfg.id, variantId: fx.cfg.red, quantity: 1 },
      ],
    });

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    const category = await call(h, 'POST', '/categories', {
      payload: { name: `EUR>=0 ${randomUUID().slice(0, 8)}`, conditions: [{ currencyCode: 'EUR', threshold: 'gte_zero' }] },
    });
    expect(category.status, JSON.stringify(category.body)).toBeLessThan(300);
    marker = await roleWith(h, ['rfqs:handle', 'catalog:read'], 'nfp');
    const mapped = await call(h, 'PUT', `/role-mappings/${marker.roleId}`, {
      payload: { target: { kind: 'category', categoryId: category.body.data.id } },
    });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    viewer = await roleWith(h, ['catalog:read'], 'nfpv');

    await fx.setBase(SEED_PRODUCT_103_ID, 'EUR', { product: tier('0'), variants: {} });
    await fx.setBase(fx.cfg.id, 'EUR', { product: [], variants: { [fx.cfg.red]: { type: 'fixed', tiers: tier('0') }, [fx.cfg.blue]: null } });
    await rebuildFlags();

    const [row] = await h
      .em()
      .getConnection()
      .execute<Array<{ sku: string }>>(`select "sku" from "products" where "id" = ?`, [SEED_PRODUCT_103_ID]);
    sku103 = row!.sku;
  }, 5 * 60_000);

  afterAll(async () => {
    if (!h) return;
    await fx?.setBase(fx.cfg.id, 'EUR', { product: [], variants: { [fx.cfg.red]: { type: 'fixed', tiers: tier('5') }, [fx.cfg.blue]: null } });
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  describe('catalog (FR-043, R-23 decision 4)', () => {
    it('the list marks a row seen only through "≥ 0" at price 0, and no other', async () => {
      const list = ok(await inject('GET', `${PRODUCTS}?pageSize=100`, marker.cookies));
      const rows = list.body.data as Array<{ id: string }>;
      expect(rows.map((r) => r.id)).not.toContain(SEED_PRODUCT_102_ID);
      expect(rowOf(rows, SEED_PRODUCT_103_ID).noFixedPrice).toBe(true);
      expect(rowOf(rows, fx.cfg.id).noFixedPrice).toBe(true);
      expect(rowOf(rows, SEED_PRODUCT_101_ID)).not.toHaveProperty('noFixedPrice');
      for (const r of rows) expect(adminProductNoFixedPriceSchema.safeParse(r).success, r.id).toBe(true);
    });

    it('the detail carries it the same way', async () => {
      expect(ok(await inject('GET', `${PRODUCTS}/${SEED_PRODUCT_103_ID}`, marker.cookies)).body.data.noFixedPrice).toBe(true);
      expect(ok(await inject('GET', `${PRODUCTS}/${fx.cfg.id}`, marker.cookies)).body.data.noFixedPrice).toBe(true);
      expect(ok(await inject('GET', `${PRODUCTS}/${SEED_PRODUCT_101_ID}`, marker.cookies)).body.data).not.toHaveProperty('noFixedPrice');
    });

    it('variant rows never carry it', async () => {
      const variants = ok(await inject('GET', `${PRODUCTS}/${fx.cfg.id}/variants`, marker.cookies));
      expect(variants.raw).not.toContain('noFixedPrice');
    });

    it('a restricted caller whose category is "> 0" sees no price-0 product, so no marker', async () => {
      const list = ok(await inject('GET', `${PRODUCTS}?pageSize=100`, fx.restricted.cookies));
      expect(list.raw).not.toContain('noFixedPrice');
      expect((list.body.data as Array<{ id: string }>).map((r) => r.id)).not.toContain(SEED_PRODUCT_103_ID);
    });

    it('SC-003, OQ-12: unrestricted callers never see it, and their answers are byte for byte the module-off answers', async () => {
      for (const cookies of [ADMIN, viewer.cookies]) {
        const list = ok(await inject('GET', `${PRODUCTS}?q=${encodeURIComponent(sku103)}`, cookies));
        const detail = ok(await inject('GET', `${PRODUCTS}/${SEED_PRODUCT_103_ID}`, cookies));
        expect(list.raw).not.toContain('noFixedPrice');
        expect(detail.raw).not.toContain('noFixedPrice');
        const off = await withModuleOff('product_visibility_rules', 'deactivated', async () => ({
          list: ok(await inject('GET', `${PRODUCTS}?q=${encodeURIComponent(sku103)}`, cookies)).raw,
          detail: ok(await inject('GET', `${PRODUCTS}/${SEED_PRODUCT_103_ID}`, cookies)).raw,
        }));
        expect(list.raw).toBe(off.list);
        expect(detail.raw).toBe(off.detail);
      }
    });

    it('with the module off, the restricted caller is not marked either', async () => {
      const off = await withModuleOff('product_visibility_rules', 'deactivated', async () => ({
        list: ok(await inject('GET', `${PRODUCTS}?q=${encodeURIComponent(sku103)}`, marker.cookies)).raw,
        detail: ok(await inject('GET', `${PRODUCTS}/${SEED_PRODUCT_103_ID}`, marker.cookies)).raw,
      }));
      expect(off.list).toContain(SEED_PRODUCT_103_ID);
      expect(off.list).not.toContain('noFixedPrice');
      expect(off.detail).not.toContain('noFixedPrice');
    });
  });

  describe('admin quote lines (M7, FR-043, Q3)', () => {
    let quote: Quote;

    it('create answers the marker on the lines that carry it, whatever their agreed price', async () => {
      const created = ok(await createdQuote(marker.cookies), 201);
      quote = created.body.data as Quote;
      expectMarkedLines(quote);
      expect(disagreements(deepStrict(quoteRequestSchema), created.body.data)).toEqual([]);
    });

    it('the detail, a modify that prices every line, and the share answer it too', async () => {
      const detail = ok(await inject('GET', `${QR}/${quote.id}`, marker.cookies));
      expectMarkedLines(detail.body.data as Quote);

      const priced = ok(
        await inject(
          'PATCH',
          `${QR}/${quote.id}`,
          marker.cookies,
          {
            items: quote.items.map((l) => ({
              id: l.id,
              productId: l.productId,
              ...(l.variantId ? { variantId: l.variantId } : {}),
              quantity: l.quantity,
              agreedUnitPrice: l.agreedUnitPrice ?? 9,
            })),
          },
          quote.version,
        ),
      );
      const modified = priced.body.data as Quote;
      for (const line of modified.items) expect(line.agreedUnitPrice, line.id).toBeGreaterThan(0);
      expectMarkedLines(modified);

      const shared = ok(await inject('POST', `${QR}/${quote.id}/share`, marker.cookies, undefined, modified.version));
      expectMarkedLines(shared.body.data as Quote);
      expect(disagreements(deepStrict(quoteRequestSchema), shared.body.data)).toEqual([]);
    });

    it('OQ-12, SC-003: the platform administrator reads the same quote with no marker', async () => {
      const detail = ok(await inject('GET', `${QR}/${quote.id}`, ADMIN));
      expect(detail.raw).not.toContain('noFixedPrice');
      const created = ok(await createdQuote(ADMIN), 201);
      expect(created.raw).not.toContain('noFixedPrice');
    });

    it('the customer’s replies never carry it', async () => {
      const detail = ok(await inject('GET', `/api/v1/quote-requests/${quote.id}`, CUSTOMER));
      expect(detail.raw).toContain(SEED_PRODUCT_103_ID);
      expect(detail.raw).not.toContain('noFixedPrice');
      const list = ok(await inject('GET', '/api/v1/quote-requests', CUSTOMER));
      expect(list.raw).not.toContain('noFixedPrice');
    });

    it('with the module off, the restricted operator’s answer carries no marker', async () => {
      const raw = await withModuleOff('product_visibility_rules', 'deactivated', async () =>
        ok(await inject('GET', `${QR}/${quote.id}`, marker.cookies)).raw,
      );
      expect(raw).toContain(SEED_PRODUCT_103_ID);
      expect(raw).not.toContain('noFixedPrice');
    });
  });
});
