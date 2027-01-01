import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { quoteAccessorySuggestionsSchema, type QuoteAccessorySuggestions } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { Product, ProductLink } from '../../helpers/package-entities.js';
import { ADMIN } from '../../integration/product_visibility_rules/fixtures.js';

/**
 * `specs/208-quote-line-editing/` T043 (R-10; FR-017–019; Q-13, S2) — edges of
 * `POST /api/v1/admin/quote-requests/accessory-suggestions` beyond `accessory-suggestions.test.ts`:
 * the 200 / 201 id limit, repeated ids, a link cycle, a self-link, all sources hidden, and a shared
 * accessory whose other source is hidden.
 */
const URL = '/api/v1/admin/quote-requests/accessory-suggestions';

describe('quote_requests — accessory suggestions, edges (spec 208 T043)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  const p: Record<string, string> = {};
  const filler: string[] = [];

  const post = (productIds: string[], cookies: Record<string, string> = ADMIN) =>
    h.app.inject({ method: 'POST', url: URL, cookies, payload: { productIds } });
  const suggest = async (productIds: string[], cookies: Record<string, string> = ADMIN): Promise<QuoteAccessorySuggestions> => {
    const res = await post(productIds, cookies);
    expect(res.statusCode, res.body).toBe(200);
    return quoteAccessorySuggestionsSchema.parse((res.json() as { data: unknown }).data);
  };
  const pairs = (r: QuoteAccessorySuggestions) => r.suggestions.map((s) => [s.product.id, s.suggestedBy]);

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    const em = h.em().fork();
    const stamp = randomUUID().slice(0, 8);
    const make = (name: string) => {
      const product = em.create(Product, {
        sku: `ACE-${stamp}-${name}`,
        slug: `ace-${stamp}-${name}`.toLowerCase(),
        type: 'simple',
        status: 'active',
        name: `Edge ${name}`,
        description: 'spec 208 T043 edges',
        visibility: 'public',
        attributeValues: {},
      });
      p[name] = product.id;
      return product;
    };
    const named = ['S', 'A', 'B', 'X', 'Y'].map(make);
    const many = Array.from({ length: 200 }, (_, i) => make(`F${i}`));
    filler.push(...many.map((m) => m.id));
    await em.persist([...named, ...many]).flush();
    const link = (source: string, target: string, position: number) =>
      em.create(ProductLink, { sourceProductId: source, targetProductId: target, kind: 'accessory', position });
    await em
      .persist([
        // S → A, S → B; a cycle: A → S.
        link(p['S']!, p['A']!, 0),
        link(p['S']!, p['B']!, 1),
        link(p['A']!, p['S']!, 0),
        // X and Y both suggest B; Y is hidden to the restricted administrator? (no: both are outside the category)
        link(p['X']!, p['B']!, 0),
        link(p['Y']!, p['B']!, 0),
        // Seeded: 101 → 103 (visible to the restricted administrator), 102 (hidden) → 103.
        link(SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID, 0),
        link(SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID, 0),
        // Fillers: the first one has an accessory too, so a 200-id batch still has one answer.
        link(filler[0]!, p['B']!, 0),
      ])
      .flush();
  }, 5 * 60_000);

  afterAll(async () => {
    if (!h) return;
    await h.em().fork().nativeDelete(ProductLink, { sourceProductId: { $in: [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID] }, kind: 'accessory' });
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  it('a link cycle: a product never suggests itself, and the accessory’s own accessory (S) is not offered', async () => {
    expect(pairs(await suggest([p['S']!]))).toEqual([
      [p['A'], [p['S']]],
      [p['B'], [p['S']]],
    ]);
  });

  it('a product requested together with its own accessory: both directions are reported once each', async () => {
    const reply = await suggest([p['S']!, p['A']!]);
    expect(pairs(reply)).toEqual([
      [p['A'], [p['S']]],
      [p['B'], [p['S']]],
      [p['S'], [p['A']]],
    ]);
  });

  it('a link from a product to itself cannot be stored (no way to make a product suggest itself)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${p['S']}/links`,
      cookies: ADMIN,
      payload: { links: [{ targetProductId: p['S'], kind: 'accessory' }] },
    });
    expect(res.statusCode, res.body).toBe(400);
    await expect(
      h.em().fork().getConnection().execute(
        `insert into "product_links" ("id","source_product_id","target_product_id","kind","position","created_at","updated_at") values (?,?,?,'accessory',0,now(),now())`,
        [randomUUID(), p['S'], p['S']],
      ),
    ).rejects.toThrow();
  });

  it('repeated ids in the request neither repeat a suggestion nor change the order', async () => {
    const once = await suggest([p['X']!, p['S']!]);
    const repeated = await suggest([p['X']!, p['S']!, p['X']!, p['S']!, p['X']!.toUpperCase()]);
    expect(pairs(repeated)).toEqual(pairs(once));
    expect(pairs(once)).toEqual([
      [p['B'], [p['X'], p['S']]],
      [p['A'], [p['S']]],
    ]);
  });

  it('exactly 200 ids is accepted (the answer is still right), 201 is refused', async () => {
    const batch = [p['S']!, ...filler.slice(0, 199)];
    expect(batch).toHaveLength(200);
    const reply = await suggest(batch);
    expect(pairs(reply)).toEqual([
      [p['A'], [p['S']]],
      [p['B'], [p['S'], filler[0]]],
    ]);
    expect((await post([...batch, filler[199]!])).statusCode).toBe(400);
  });

  it('200 copies of one id are accepted and answer as that one id', async () => {
    const reply = await suggest(Array.from({ length: 200 }, () => p['S']!));
    expect(pairs(reply)).toEqual([
      [p['A'], [p['S']]],
      [p['B'], [p['S']]],
    ]);
  });

  it('a 200-id batch for the restricted administrator keeps the visible source and drops the rest', async () => {
    const reply = await suggest([SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, ...filler.slice(0, 198)], fx.restricted.cookies);
    expect(pairs(reply)).toEqual([[SEED_PRODUCT_103_ID, [SEED_PRODUCT_101_ID]]]);
  });

  it('all sources hidden: an empty list, however many are named', async () => {
    expect(await suggest([SEED_PRODUCT_102_ID, p['X']!, p['Y']!, p['S']!], fx.restricted.cookies)).toEqual({ suggestions: [] });
  });

  it('a shared accessory whose other source is hidden lists only the visible source', async () => {
    const reply = await suggest([SEED_PRODUCT_102_ID, SEED_PRODUCT_101_ID], fx.restricted.cookies);
    expect(pairs(reply)).toEqual([[SEED_PRODUCT_103_ID, [SEED_PRODUCT_101_ID]]]);
    expect(JSON.stringify(reply)).not.toContain(SEED_PRODUCT_102_ID);
  });
});
