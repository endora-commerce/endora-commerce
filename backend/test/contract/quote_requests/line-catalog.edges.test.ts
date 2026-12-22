import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUOTE_LINE_CATALOG_NEUTRAL_ENTRY, quoteLineCatalogKey, quoteLineCatalogSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, tier, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { Product } from '../../helpers/package-entities.js';
import { ADMIN, flagsOf, settleFlags } from '../../integration/product_visibility_rules/fixtures.js';

/**
 * `specs/208-quote-line-editing/` T041 (QA edges; `contracts/quote-line-api.md` §3; FR-007, FR-009,
 * FR-010; Q-13, S2) — the cases the author's `line-catalog.test.ts` leaves out, all compared on
 * the raw JSON of an entry: hidden, hidden-variant, unknown, deleted, archived and a foreign variant
 * are one and the same entry from GET and POST; a null variant on a configurable product; exactly
 * 200 lines; a quote with no sales channel; a product with no image; every variant hidden.
 */
const QR = '/api/v1/admin/quote-requests';
const NEUTRAL = JSON.stringify(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);

describe('quote_requests — the line catalogue routes, edges (spec 208 T041, QA)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let quoteId: string;
  let deletedId: string;
  let archivedId: string;
  const created: string[] = [];

  const inject = async (method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: unknown) => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null };
  };
  const entries = (res: { status: number; raw: string; body: { data: unknown } }) => {
    expect(res.status, res.raw).toBe(200);
    return quoteLineCatalogSchema.parse(res.body.data).entries;
  };
  const k = (line: { productId: string; variantId: string | null }) => quoteLineCatalogKey(line.productId, line.variantId);
  const post = (cookies: Record<string, string>, lines: unknown[]) => inject('POST', `${QR}/line-catalog`, cookies, { lines });
  const makeProduct = async (label: string) => {
    const stamp = randomUUID().slice(0, 8);
    const product = h.em().create(Product, {
      sku: `QA208-${label}-${stamp}`,
      slug: `qa208-${label}-${stamp}`,
      type: 'simple',
      status: 'active',
      name: `QA 208 ${label} ${stamp}`,
      description: 'spec 208 QA',
      visibility: 'public',
      attributeValues: {},
    });
    await h.em().persist(product).flush();
    await h.em().nativeUpdate(Product, { id: product.id }, { manageStock: false });
    created.push(product.id);
    return product.id;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    deletedId = await makeProduct('deleted');
    archivedId = await makeProduct('archived');
    const res = await inject('POST', QR, ADMIN, {
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      items: [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
        { productId: fx.cfg.id, variantId: fx.cfg.red, quantity: 1 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1 },
        { productId: deletedId, quantity: 1 },
        { productId: archivedId, quantity: 1 },
      ],
    });
    expect(res.status, res.raw).toBe(201);
    quoteId = res.body.data.id;
    // Deleted and archived only after the quote holds them: the read must not show them.
    await h.em().nativeUpdate(Product, { id: deletedId }, { deletedAt: new Date() });
    await h.em().nativeUpdate(Product, { id: archivedId }, { archivedAt: new Date() });
  }, 5 * 60_000);

  afterAll(async () => {
    if (!h) return;
    await h.em().nativeDelete(Product, { id: { $in: created } }).catch(() => undefined);
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  it('hidden, hidden-variant, unknown, deleted, archived and foreign-variant lines: one entry, byte for byte, from GET and POST, for both administrators', async () => {
    const unknown = { productId: randomUUID(), variantId: null };
    const lines = [
      { productId: SEED_PRODUCT_102_ID, variantId: null }, // hidden to the restricted admin
      { productId: fx.cfg.id, variantId: fx.cfg.blue }, // hidden variant of a visible product
      unknown,
      { productId: deletedId, variantId: null },
      { productId: archivedId, variantId: null },
      { productId: SEED_PRODUCT_101_ID, variantId: fx.cfg.red }, // a variant of another product
      { productId: fx.cfg.id, variantId: randomUUID() }, // a variant that does not exist
    ];
    const restricted = entries(await post(fx.restricted.cookies, lines));
    const admin = entries(await post(ADMIN, lines));
    // Deleted and archived are neutral for everybody, so the restricted admin cannot tell them from the rest.
    for (const line of lines.slice(2)) {
      expect(JSON.stringify(restricted[k(line)]), `restricted ${k(line)}`).toBe(NEUTRAL);
      expect(JSON.stringify(admin[k(line)]), `admin ${k(line)}`).toBe(NEUTRAL);
    }
    expect(JSON.stringify(restricted[k(lines[0]!)])).toBe(NEUTRAL);
    expect(JSON.stringify(restricted[k(lines[1]!)])).toBe(NEUTRAL);
    expect(admin[k(lines[0]!)]!.exists).toBe(true);
    expect(admin[k(lines[1]!)]!.exists).toBe(true);

    // The same from GET, on the quote that holds the real ones.
    const getRestricted = entries(await inject('GET', `${QR}/${quoteId}/line-catalog`, fx.restricted.cookies));
    const getAdmin = entries(await inject('GET', `${QR}/${quoteId}/line-catalog`, ADMIN));
    for (const [reply, who] of [[getRestricted, 'restricted'], [getAdmin, 'admin']] as const) {
      expect(JSON.stringify(reply[k({ productId: deletedId, variantId: null })]), who).toBe(NEUTRAL);
      expect(JSON.stringify(reply[k({ productId: archivedId, variantId: null })]), who).toBe(NEUTRAL);
    }
    expect(JSON.stringify(getRestricted[k(lines[0]!)])).toBe(NEUTRAL);
    expect(JSON.stringify(getRestricted[k(lines[1]!)])).toBe(NEUTRAL);
    expect(getRestricted[k({ productId: SEED_PRODUCT_101_ID, variantId: null })]!.exists).toBe(true);
    expect(getRestricted[k({ productId: fx.cfg.id, variantId: fx.cfg.red })]!.exists).toBe(true);
  });

  it('variantId null on a configurable product with some variants visible answers the product’s own entry, as the write side allows it', async () => {
    const line = { productId: fx.cfg.id, variantId: null };
    const restricted = entries(await post(fx.restricted.cookies, [line, { productId: fx.cfg.id, variantId: fx.cfg.red }]));
    const admin = entries(await post(ADMIN, [line]));
    expect(restricted[k(line)]!.exists).toBe(true);
    expect(restricted[k(line)]!.sku).toMatch(/^VLF-/);
    expect(restricted[k(line)]!.sku).not.toMatch(/^VLF-[RB]-/);
    expect(JSON.stringify(restricted[k(line)])).toBe(JSON.stringify(admin[k(line)]));
  });

  it('duplicate lines answer one entry; upper-case ids answer under the lower-case key; a product with no image has a null thumbnail', async () => {
    const dup = { productId: SEED_PRODUCT_101_ID, variantId: null };
    const upper = { productId: fx.cfg.id.toUpperCase(), variantId: fx.cfg.red.toUpperCase() };
    const reply = entries(await post(ADMIN, [dup, dup, upper, upper]));
    expect(Object.keys(reply).sort()).toEqual([k(dup), k({ productId: fx.cfg.id, variantId: fx.cfg.red })].sort());
    expect(reply[k({ productId: fx.cfg.id, variantId: fx.cfg.red })]!.thumbnailUrl).toBeNull();
  });

  it('exactly 200 lines → 200 with 200 entries; 201 → 400; an empty list → 400', async () => {
    const two = Array.from({ length: 200 }, () => ({ productId: randomUUID(), variantId: null }));
    const ok = entries(await post(fx.restricted.cookies, two));
    expect(Object.keys(ok)).toHaveLength(200);
    for (const entry of Object.values(ok)) expect(JSON.stringify(entry)).toBe(NEUTRAL);
    expect((await post(ADMIN, [...two, { productId: randomUUID(), variantId: null }])).status).toBe(400);
    expect((await post(ADMIN, [])).status).toBe(400);
  });

  it('a quote with no sales channel: the platform default channel answers, 200 for both administrators', async () => {
    await h.em().getConnection().execute('update "quote_requests" set "sales_channel_id" = null where "id" = ?', [quoteId]);
    for (const cookies of [ADMIN, fx.restricted.cookies]) {
      const reply = entries(await inject('GET', `${QR}/${quoteId}/line-catalog`, cookies));
      expect(Object.keys(reply)).toHaveLength(6);
    }
  });

  it('every variant of the configurable product hidden: the product, red and blue are all neutral for the restricted administrator only', async () => {
    const all = [
      { productId: fx.cfg.id, variantId: null },
      { productId: fx.cfg.id, variantId: fx.cfg.red },
      { productId: fx.cfg.id, variantId: fx.cfg.blue },
    ];
    await fx.setBase(fx.cfg.id, 'EUR', { product: [], variants: { [fx.cfg.red]: null, [fx.cfg.blue]: null } });
    await flagsOf(h).requestRebuild(['EUR', 'PLN']);
    await settleFlags(h);
    try {
      const restricted = entries(await post(fx.restricted.cookies, all));
      const admin = entries(await post(ADMIN, all));
      for (const line of all) {
        expect(JSON.stringify(restricted[k(line)]), `restricted ${k(line)}`).toBe(NEUTRAL);
        expect(admin[k(line)]!.exists, `admin ${k(line)}`).toBe(true);
      }
    } finally {
      await fx.setBase(fx.cfg.id, 'EUR', { product: [], variants: { [fx.cfg.red]: { type: 'fixed', tiers: tier('5') }, [fx.cfg.blue]: null } });
      await flagsOf(h).requestRebuild(['EUR', 'PLN']);
      await settleFlags(h);
    }
  });
});
