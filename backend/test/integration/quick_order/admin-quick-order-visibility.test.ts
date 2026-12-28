import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, type AdminProductVisibilityPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  SEED_PRODUCT_101_ID,
  SEED_PRODUCT_101_SKU,
  SEED_PRODUCT_102_ID,
  SEED_PRODUCT_102_SKU,
  SEED_PRODUCT_103_ID,
  SEED_PRODUCT_103_SKU,
} from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { setupRuleExcludedFixture, type RuleExcludedFixture } from '../../helpers/rule-excluded-fixture.js';
import { ADMIN, roleWith, scopePort, type TestRole } from '../product_visibility_rules/fixtures.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const CODE = 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY';
const BUILD = '/api/v1/admin/quick-order/build';
const IMPORT = '/api/v1/admin/quick-order/import';
const ON_BEHALF = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const AXES = ['deactivated', 'platform-unavailable'] as const;
const TARGETS = ['cart', 'quote_request'] as const;

interface Reply {
  status: number;
  raw: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the envelope as each route answers it
  body: any;
}

/**
 * Spec `product-visibility-rules` T135, T136 (FR-104, D19; US5-14 – US5-18; FR-023, FR-073,
 * FR-097; research R-26 decision 2; threat TM-21) — the quick order on behalf of a customer
 * (`POST /api/v1/admin/quick-order/build` and `/import`) for an administrator restricted to a
 * visibility category.
 *
 * - **Build**, both targets: a line outside the category refuses the whole build with
 *   `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, `details = [{ path: 'items.<i>' }]` by request index,
 *   and nothing is written — the customer's basket is unchanged and no quote request is created. A
 *   fail-closed administrator is refused every line; a line naming a product that does not exist
 *   is refused like a hidden one.
 * - **Import**: a hidden product's SKU and a hidden variant's SKU are answered exactly as an unknown
 *   SKU; attribute columns naming a hidden variant of a visible product are answered exactly as a
 *   combination no variant has (D1, FR-005, FR-033), and a hidden variant never makes a row
 *   ambiguous.
 * - Unchanged: an unrestricted administrator, the module off on either axis, every line visible,
 *   a rule-excluded line, the buyer's own build and import (also by an impersonating administrator).
 *
 * The category is "EUR > 0" (`visibility-lines-fixture.ts`): `101`, `103` and the configurable
 * product's red variant are in it; `102` and the blue variant are not.
 */
describe('admin quick order on behalf — the visibility category (spec product-visibility-rules, T135, T136)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let rules: RuleExcludedFixture;
  /** A quote handler no mapping names: fail-closed (`no_category`, FR-023). */
  let failClosed: TestRole;
  let cfgSku = '';
  let redSku = '';
  let blueSku = '';
  /** Every call the port's line refusal and filter get. */
  const asked: string[] = [];
  let restore: (() => void) | undefined;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const completeActiveBaskets = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
  const inject = async (url: string, cookies: Record<string, string>, payload: unknown): Promise<Reply> => {
    const res = await h.app.inject({ method: 'POST', url, cookies, payload: payload as never });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null };
  };
  const build = (cookies: Record<string, string>, target: (typeof TARGETS)[number], items: Array<Record<string, unknown>>) =>
    inject(BUILD, cookies, { target, onBehalfOf: ON_BEHALF, items });
  const importCsv = (cookies: Record<string, string>, csv: string, url = IMPORT) => inject(url, cookies, { csv });

  /** Everything a refused build must leave as it was: the customer's baskets and lines, and the quote requests. */
  const fingerprint = async () => ({
    carts: await sql(
      `select c."id", c."status", c."updated_at", coalesce(json_agg(json_build_object('p', i."product_id", 'v', i."variant_id", 'q', i."quantity") order by i."id")
              filter (where i."id" is not null), '[]') as "items"
         from "carts" c left join "cart_items" i on i."cart_id" = c."id"
        where c."customer_account_id" = ? group by c."id" order by c."id"`,
      [TEST_CUSTOMER_ID],
    ),
    quotes: (await sql<{ n: number }>(`select count(*)::int as n from "quote_requests" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n,
    quoteBusinessIds: await sql(`select "business_id" from "quote_requests" order by "business_id"`),
  });

  /** The refusal, exactly: the code, and `details` naming the paths and nothing else (TM-15). */
  const expectRefused = (res: Reply, paths: string[]) => {
    expect(res.status, res.raw).toBe(422);
    expect(res.body.error.code).toBe(CODE);
    expect(res.body.error.details).toEqual(paths.map((path) => ({ path })));
    expect(res.raw).not.toContain(fx.categoryName);
    expect(res.raw).not.toMatch(/noFixedPrice|EUR|unitPrice/);
  };

  const mixedLines = () => [
    { productId: SEED_PRODUCT_101_ID, quantity: 1 },
    { productId: SEED_PRODUCT_102_ID, quantity: 1 },
    { productId: fx.cfg.id, variantId: fx.cfg.red, quantity: 1 },
    { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1 },
  ];
  const visibleLines = () => [
    { productId: SEED_PRODUCT_101_ID, quantity: 1 },
    { productId: fx.cfg.id, variantId: fx.cfg.red, quantity: 1 },
  ];
  /** The pasted rows of US5-16: a hidden product's SKU, a hidden variant's SKU, and attribute columns naming one. */
  const hiddenCsv = () =>
    ['sku,quantity,color', `${SEED_PRODUCT_101_SKU},1,`, `${SEED_PRODUCT_102_SKU},2,`, `${blueSku},3,`, `${cfgSku},4,blue`, `${redSku},5,`].join('\n');
  /** The same rows, the hidden SKUs replaced by SKUs nobody sells and the hidden colour by one no variant has. */
  const unknownCsv = (run: string) =>
    ['sku,quantity,color', `${SEED_PRODUCT_101_SKU},1,`, `NOPE-A-${run},2,`, `NOPE-B-${run},3,`, `${cfgSku},4,green`, `${redSku},5,`].join('\n');

  beforeAll(async () => {
    h = await setupBackendServer();
    await completeActiveBaskets();
    fx = await setupVisibilityLinesFixture(h);
    rules = await setupRuleExcludedFixture(h);
    failClosed = await roleWith(h, ['rfqs:handle', 'orders:read', 'orders:write', 'catalog:read'], 'qofc');
    cfgSku = (await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [fx.cfg.id]))[0]!.sku;
    redSku = (await sql<{ sku: string }>(`select "sku" from "product_variants" where "id" = ?`, [fx.cfg.red]))[0]!.sku;
    blueSku = (await sql<{ sku: string }>(`select "sku" from "product_variants" where "id" = ?`, [fx.cfg.blue]))[0]!.sku;

    // Record the calls the port gets: the buyer's paths and the off state must make none.
    const port = scopePort(h) as unknown as Record<string, (...args: unknown[]) => unknown>;
    const names = ['resolveScope', 'assertLinesInCategory', 'filterVisible'] as const;
    const originals = Object.fromEntries(names.map((name) => [name, port[name]!]));
    for (const name of names) {
      port[name] = function (this: unknown, ...args: unknown[]) {
        asked.push(name);
        return originals[name]!.apply(this, args);
      };
    }
    restore = () => {
      for (const name of names) port[name] = originals[name]!;
    };
  }, 10 * 60_000);

  beforeEach(async () => {
    asked.length = 0;
    await completeActiveBaskets();
  });

  afterAll(async () => {
    restore?.();
    if (!h) return;
    await completeActiveBaskets();
    await rules?.teardown();
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  describe('build (T135, US5-14, US5-15)', () => {
    it.each(TARGETS)('%s: a product or variant outside the category refuses the whole build, and nothing is written', async (target) => {
      const before = await fingerprint();
      expectRefused(await build(fx.restricted.cookies, target, mixedLines()), ['items.1', 'items.3']);
      expect(await fingerprint()).toEqual(before);
      expect(asked).toContain('assertLinesInCategory');
    });

    it('cart: the customer’s basket keeps the lines it held, the build’s visible ones are not added either', async () => {
      const seeded = await build(ADMIN, 'cart', [{ productId: SEED_PRODUCT_103_ID, quantity: 2 }]);
      expect(seeded.status, seeded.raw).toBe(200);
      const before = await fingerprint();
      expectRefused(await build(fx.restricted.cookies, 'cart', mixedLines()), ['items.1', 'items.3']);
      expect(await fingerprint()).toEqual(before);
    });

    it.each(TARGETS)('%s: fail-closed (FR-023) — every line is refused, and nothing is written', async (target) => {
      const before = await fingerprint();
      expectRefused(await build(failClosed.cookies, target, visibleLines()), ['items.0', 'items.1']);
      expect(await fingerprint()).toEqual(before);
    });

    it.each(TARGETS)('%s: a line naming a product or variant that does not exist is refused like a hidden one', async (target) => {
      const before = await fingerprint();
      const res = await build(fx.restricted.cookies, target, [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: randomUUID(), quantity: 1 },
        { productId: fx.cfg.id, variantId: randomUUID(), quantity: 1 },
      ]);
      expectRefused(res, ['items.1', 'items.2']);
      expect(await fingerprint()).toEqual(before);
    });

    it('regression pin — an unrestricted administrator keeps today’s answers for a missing product', async () => {
      const missing = randomUUID();
      const cart = await build(ADMIN, 'cart', [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: missing, quantity: 1 },
      ]);
      expect(cart.status, cart.raw).toBe(200);
      expect(cart.body.data.addedCount).toBe(1);
      expect(cart.body.data.rejected).toEqual([{ index: 1, productId: missing, variantId: null, quantity: 1, reason: 'product_not_found', message: 'Product not found' }]);

      const quote = await build(ADMIN, 'quote_request', [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: missing, quantity: 1 },
      ]);
      expect(quote.status, quote.raw).toBe(404);
      expect(quote.body.error.code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    });

    it.each(TARGETS)('%s: every line visible — the build answers as today (US5-17)', async (target) => {
      const res = await build(fx.restricted.cookies, target, visibleLines());
      expect(res.status, res.raw).toBe(200);
      expect(res.raw).not.toContain(CODE);
      if (target === 'cart') expect(res.body.data.addedCount).toBe(2);
      else expect(res.body.data.quoteRequestId).toBeTruthy();
    });

    it.each(TARGETS)('%s: an unrestricted administrator builds the out-of-category lines as today (FR-073)', async (target) => {
      const res = await build(ADMIN, target, mixedLines());
      expect(res.status, res.raw).toBe(200);
      expect(res.raw).not.toContain(CODE);
    });

    it.each(AXES)('%s: with the module off the restricted administrator builds as today, and the port is not asked', async (axis) => {
      const answers = await withModuleOff('product_visibility_rules', axis, async () => {
        const cart = await build(fx.restricted.cookies, 'cart', mixedLines());
        await completeActiveBaskets();
        const quote = await build(fx.restricted.cookies, 'quote_request', mixedLines());
        return [cart, quote];
      });
      for (const res of answers) {
        expect(res.status, res.raw).toBe(200);
        expect(res.raw).not.toContain(CODE);
      }
      expect(asked).toEqual([]);
    });

    it('a rule-excluded line is judged as today: the basket reports it, no admission (FR-091, FR-104)', async () => {
      const excluded = await rules.product('qo-rule-excluded');
      await rules.exclude(excluded.id);
      try {
        const res = await build(ADMIN, 'cart', [
          { productId: SEED_PRODUCT_101_ID, quantity: 1 },
          { productId: excluded.id, quantity: 1 },
        ]);
        expect(res.status, res.raw).toBe(200);
        expect(res.body.data.rejected).toEqual([{ index: 1, productId: excluded.id, variantId: null, quantity: 1, reason: 'product_not_found', message: 'Product not found' }]);
      } finally {
        // The rest of the file runs on a channel no rule governs.
        await rules.detach();
      }
    });

    it('TM-3 (4): present but failing, the build answers 5xx on both targets and writes nothing', async () => {
      const port = scopePort(h);
      const original = port.resolveScope;
      port.resolveScope = async () => {
        throw new Error('visibility scope unreadable (test)');
      };
      try {
        const before = await fingerprint();
        for (const target of TARGETS) {
          const res = await build(fx.restricted.cookies, target, visibleLines());
          expect(res.status, res.raw).toBeGreaterThanOrEqual(500);
        }
        expect(await fingerprint()).toEqual(before);
      } finally {
        port.resolveScope = original;
      }
    });
  });

  describe('import (T136, US5-16)', () => {
    it('a hidden product’s SKU and a hidden variant’s SKU read as unknown SKUs; attribute columns naming a hidden variant read as a colour no variant has', async () => {
      const run = randomUUID().slice(0, 8);
      const hidden = await importCsv(fx.restricted.cookies, hiddenCsv());
      const unknown = await importCsv(fx.restricted.cookies, unknownCsv(run));
      expect(hidden.status, hidden.raw).toBe(200);
      expect(unknown.status, unknown.raw).toBe(200);
      const strip = (rows: Array<{ line: number; raw: string; reason: string }>) => rows.map(({ raw: _raw, ...rest }) => rest);
      // Same lines, reasons, order and fields; only `raw` — the operator's own text — differs.
      expect(strip(hidden.body.data.rejected)).toEqual(strip(unknown.body.data.rejected));
      expect(hidden.body.data.rejected).toEqual([
        { line: 3, raw: `${SEED_PRODUCT_102_SKU},2,`, reason: 'product_not_found' },
        { line: 4, raw: `${blueSku},3,`, reason: 'product_not_found' },
        { line: 5, raw: `${cfgSku},4,blue`, reason: 'variant_not_resolved' },
      ]);
      expect(hidden.body.data.recognized).toEqual(unknown.body.data.recognized);
      expect(hidden.body.data.summary).toEqual(unknown.body.data.summary);
      expect(hidden.body.data.summary).toMatchObject({ recognizedCount: 2, rejectedCount: 3 });
      expect(hidden.raw).not.toContain(SEED_PRODUCT_102_ID);
      expect(hidden.raw).not.toContain(fx.cfg.blue);
    });

    it('a hidden variant never makes a row ambiguous: the configurable product’s SKU alone resolves to its visible variant', async () => {
      const csv = ['sku,quantity', `${cfgSku},2`].join('\n');
      const restricted = await importCsv(fx.restricted.cookies, csv);
      expect(restricted.status, restricted.raw).toBe(200);
      expect(restricted.body.data.rejected).toEqual([]);
      expect((restricted.body.data.recognized as Array<{ productId: string; variantId: string | null }>).map((r) => [r.productId, r.variantId])).toEqual([
        [fx.cfg.id, fx.cfg.red],
      ]);
      expect(restricted.raw).not.toContain(fx.cfg.blue);
      // Regression pin: unrestricted, both variants match, so the row is ambiguous as today.
      const unrestricted = await importCsv(ADMIN, csv);
      expect(unrestricted.status, unrestricted.raw).toBe(200);
      expect(unrestricted.body.data.rejected).toEqual([{ line: 2, raw: `${cfgSku},2`, reason: 'variant_ambiguous' }]);
    });

    it('a merged row that holds a hidden product is rejected under each line it was reported on', async () => {
      const res = await importCsv(fx.restricted.cookies, ['sku,quantity', `${SEED_PRODUCT_102_SKU},1`, `${SEED_PRODUCT_101_SKU},1`, `${SEED_PRODUCT_102_SKU},2`].join('\n'));
      expect(res.status, res.raw).toBe(200);
      expect(res.body.data.rejected).toEqual([
        { line: 2, raw: `${SEED_PRODUCT_102_SKU},1`, reason: 'product_not_found' },
        { line: 4, raw: `${SEED_PRODUCT_102_SKU},2`, reason: 'product_not_found' },
      ]);
      expect(res.body.data.summary).toMatchObject({ recognizedCount: 1, rejectedCount: 2, mergedCount: 0 });
    });

    it('fail-closed (FR-023): every pasted row is an unknown SKU, recognizedCount 0', async () => {
      const res = await importCsv(failClosed.cookies, ['sku,quantity', `${SEED_PRODUCT_101_SKU},1`, `${SEED_PRODUCT_103_SKU},1`, `${redSku},1`].join('\n'));
      expect(res.status, res.raw).toBe(200);
      expect(res.body.data.recognized).toEqual([]);
      expect(res.body.data.rejected.map((r: { line: number; reason: string }) => [r.line, r.reason])).toEqual([
        [2, 'product_not_found'],
        [3, 'product_not_found'],
        [4, 'product_not_found'],
      ]);
      expect(res.body.data.summary).toMatchObject({ recognizedCount: 0, rejectedCount: 3 });
    });

    /** Unnarrowed, the blue variant's SKU and the attribute columns naming it are one merged line. */
    const unnarrowed = { recognizedCount: 4, rejectedCount: 0, mergedCount: 1 };

    it('an unrestricted administrator recognises the hidden SKUs as today (FR-073)', async () => {
      const res = await importCsv(ADMIN, hiddenCsv());
      expect(res.status, res.raw).toBe(200);
      expect(res.body.data.rejected).toEqual([]);
      expect(res.body.data.summary).toMatchObject(unnarrowed);
      expect((res.body.data.recognized as Array<{ productId: string; variantId: string | null }>).map((r) => [r.productId, r.variantId])).toEqual([
        [SEED_PRODUCT_101_ID, null],
        [SEED_PRODUCT_102_ID, null],
        [fx.cfg.id, fx.cfg.blue],
        [fx.cfg.id, fx.cfg.red],
      ]);
    });

    it.each(AXES)('%s: with the module off the restricted administrator’s import is today’s, and the port is not asked', async (axis) => {
      const res = await withModuleOff('product_visibility_rules', axis, () => importCsv(fx.restricted.cookies, hiddenCsv()));
      expect(res.status, res.raw).toBe(200);
      expect(res.body.data.summary).toMatchObject(unnarrowed);
      expect(asked).toEqual([]);
    });

    it('TM-3 (4): present but failing, the import answers 5xx — never an unfiltered answer', async () => {
      const port = scopePort(h) as AdminProductVisibilityPort;
      const original = port.resolveScope;
      port.resolveScope = async () => {
        throw new Error('visibility scope unreadable (test)');
      };
      try {
        const res = await importCsv(fx.restricted.cookies, hiddenCsv());
        expect(res.status, res.raw).toBeGreaterThanOrEqual(500);
        expect(res.raw).not.toContain(SEED_PRODUCT_102_ID);
      } finally {
        port.resolveScope = original;
      }
    });
  });

  describe('the buyer’s own quick order is unchanged (FR-097, US5-18)', () => {
    /** Start an impersonation of the test customer; the session cookie it mints. */
    const impersonate = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/impersonate`,
        cookies,
        payload: { reason: 'spec product-visibility-rules T135' },
      });
      expect(res.statusCode, res.body).toBe(200);
      const raw = [res.headers['set-cookie'] ?? []].flat().join('\n');
      const m = /b2b_session=([^;]+)/.exec(raw);
      if (!m) throw new Error(`no session cookie in: ${raw}`);
      return { b2b_session: decodeURIComponent(m[1]!) };
    };

    const expectBuyerPathsUnchecked = async (session: Record<string, string>) => {
      asked.length = 0;
      const imported = await importCsv(session, ['sku,quantity', `${SEED_PRODUCT_101_SKU},1`, `${SEED_PRODUCT_102_SKU},1`].join('\n'), '/api/v1/quick-order/import');
      expect(imported.status, imported.raw).toBe(200);
      expect((imported.body.data.recognized as Array<{ productId: string }>).map((r) => r.productId)).toContain(SEED_PRODUCT_102_ID);
      for (const target of TARGETS) {
        await completeActiveBaskets();
        const res = await inject('/api/v1/quick-order/build', session, { target, items: mixedLines() });
        expect(res.status, res.raw).toBe(200);
        expect(res.raw).not.toContain(CODE);
      }
      // No line check and no narrowing on the buyer's paths (what else reads a scope is not this file's subject).
      expect(asked).not.toContain('assertLinesInCategory');
      expect(asked).not.toContain('filterVisible');
      await completeActiveBaskets();
    };

    it('the buyer imports and builds hidden lines as today, and the port is never asked', async () => {
      await expectBuyerPathsUnchecked(CUSTOMER);
    });

    it('an administrator impersonating the buyer acts as the buyer: nothing is checked', async () => {
      await expectBuyerPathsUnchecked(await impersonate(ADMIN));
    });
  });
});
