import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { quoteAccessorySuggestionsSchema, type QuoteAccessorySuggestions } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { Product, ProductLink } from '../../helpers/package-entities.js';
import { ADMIN, roleWith, type TestRole } from '../../integration/product_visibility_rules/fixtures.js';

/**
 * `specs/208-quote-line-editing/` T043 (R-10; `contracts/quote-line-api.md` §4; FR-015, FR-017–019,
 * A-10; Q-13, S2, S10) — `POST /api/v1/admin/quote-requests/accessory-suggestions`.
 *
 * The restricted administrator is `visibility-lines-fixture.ts`'s: `101` and `103` are in their
 * category, `102` is not.
 */
const URL = '/api/v1/admin/quote-requests/accessory-suggestions';

describe('quote_requests — accessory suggestions (spec 208 T043)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let handlerOnly: TestRole;
  const p: Record<string, string> = {};
  const linkIds: string[] = [];

  const post = async (payload: unknown, cookies: Record<string, string> = ADMIN) => {
    const res = await h.app.inject({ method: 'POST', url: URL, cookies, payload: payload as never });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null };
  };
  const suggest = async (productIds: string[], cookies: Record<string, string> = ADMIN): Promise<QuoteAccessorySuggestions> => {
    const res = await post({ productIds }, cookies);
    expect(res.status, res.raw).toBe(200);
    return quoteAccessorySuggestionsSchema.parse((res.body as { data: unknown }).data);
  };
  const pairs = (reply: QuoteAccessorySuggestions) => reply.suggestions.map((s) => [s.product.id, s.suggestedBy]);

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    handlerOnly = await roleWith(h, ['rfqs:handle'], 'acs');

    const em = h.em().fork();
    const stamp = randomUUID().slice(0, 8);
    const make = (name: string, over: Record<string, unknown> = {}) => {
      const product = em.create(Product, {
        sku: `ACS-${stamp}-${name}`,
        slug: `acs-${stamp}-${name}`.toLowerCase(),
        type: 'simple',
        status: 'active',
        name: `Accessory ${name}`,
        description: 'spec 208 T043',
        visibility: 'public',
        attributeValues: {},
        ...over,
      });
      p[name] = product.id;
      return product;
    };
    await em
      .persist([
        make('S1'),
        make('S2'),
        make('S3'),
        make('A1'),
        make('A2'),
        make('INACTIVE', { status: 'inactive' }),
        make('ARCHIVED', { archivedAt: new Date() }),
        make('DELETED', { deletedAt: new Date() }),
        make('NESTED'),
      ])
      .flush();
    const link = (source: string, target: string, position: number) => {
      const row = em.create(ProductLink, { sourceProductId: source, targetProductId: target, kind: 'accessory', position });
      linkIds.push(row.id);
      return row;
    };
    await em
      .persist([
        link(p['S1']!, p['A2']!, 0),
        link(p['S1']!, p['A1']!, 1),
        link(p['S1']!, p['INACTIVE']!, 2),
        link(p['S1']!, p['ARCHIVED']!, 3),
        link(p['S1']!, p['DELETED']!, 4),
        link(p['S2']!, p['A1']!, 0),
        link(p['A1']!, p['NESTED']!, 0),
        // A cross-sell is not an accessory.
        em.create(ProductLink, { sourceProductId: p['S2']!, targetProductId: p['A2']!, kind: 'cross_sell' }),
        // The restricted administrator's catalogue: 101 → 103 (visible) and 102 (hidden); 102 → 103.
        link(SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID, 0),
        link(SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, 1),
        link(SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID, 0),
      ])
      .flush();
  }, 5 * 60_000);

  afterAll(async () => {
    if (!h) return;
    await h.em().fork().nativeDelete(ProductLink, { sourceProductId: { $in: [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID] }, kind: 'accessory' });
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  it('two products sharing an accessory: listed once, suggested by both, by first suggester then position', async () => {
    const reply = await suggest([p['S1']!, p['S2']!]);
    expect(pairs(reply)).toEqual([
      [p['A2'], [p['S1']]],
      [p['A1'], [p['S1'], p['S2']]],
    ]);
    expect(reply.suggestions[0]!.product).toMatchObject({ id: p['A2'], name: 'Accessory A2' });
    expect(pairs(await suggest([p['S2']!, p['S1']!]))).toEqual([
      [p['A1'], [p['S2'], p['S1']]],
      [p['A2'], [p['S1']]],
    ]);
  });

  it('inactive, archived and deleted accessories are left out', async () => {
    const ids = (await suggest([p['S1']!])).suggestions.map((s) => s.product.id);
    expect(ids).toEqual([p['A2'], p['A1']]);
  });

  it('a product with no accessories gives an empty list', async () => {
    expect(await suggest([p['S3']!])).toEqual({ suggestions: [] });
  });

  it('one level only: an accessory’s own accessories are not listed', async () => {
    const ids = (await suggest([p['S1']!])).suggestions.map((s) => s.product.id);
    expect(ids).not.toContain(p['NESTED']);
  });

  it('ids answer in lower case whatever the request spelling', async () => {
    expect(pairs(await suggest([p['S2']!.toUpperCase()]))).toEqual([[p['A1'], [p['S2']]]]);
  });

  describe('guards (S10)', () => {
    it('catalog:read is required beside rfqs:handle → 403', async () => {
      expect((await post({ productIds: [p['S1']] }, handlerOnly.cookies)).status).toBe(403);
    });

    it('an invalid body and no catalog:read → 403, not 400', async () => {
      expect((await post({ productIds: 'nope' }, handlerOnly.cookies)).status).toBe(403);
    });

    it('an invalid body with the permissions → 400', async () => {
      expect((await post({ productIds: [] })).status).toBe(400);
      expect((await post({ productIds: ['not-a-uuid'] })).status).toBe(400);
      expect((await post({ productIds: Array.from({ length: 201 }, () => p['S1']) })).status).toBe(400);
      expect((await post({ productIds: [p['S1']], extra: true })).status).toBe(400);
    });

    it('without an admin session → 401', async () => {
      const res = await h.app.inject({ method: 'POST', url: URL, payload: { productIds: [p['S1']] } });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('restricted administrator (FR-015, FR-019, A-10; Q-13, S2)', () => {
    it('the platform administrator gets both accessories of 101', async () => {
      expect(pairs(await suggest([SEED_PRODUCT_101_ID]))).toEqual([
        [SEED_PRODUCT_103_ID, [SEED_PRODUCT_101_ID]],
        [SEED_PRODUCT_102_ID, [SEED_PRODUCT_101_ID]],
      ]);
    });

    it('an accessory hidden from the administrator is left out, a visible one remains', async () => {
      expect(pairs(await suggest([SEED_PRODUCT_101_ID], fx.restricted.cookies))).toEqual([[SEED_PRODUCT_103_ID, [SEED_PRODUCT_101_ID]]]);
    });

    it('a hidden source yields no suggestion and never appears in suggestedBy', async () => {
      expect(await suggest([SEED_PRODUCT_102_ID], fx.restricted.cookies)).toEqual({ suggestions: [] });
      expect(pairs(await suggest([SEED_PRODUCT_102_ID, SEED_PRODUCT_101_ID], fx.restricted.cookies))).toEqual([
        [SEED_PRODUCT_103_ID, [SEED_PRODUCT_101_ID]],
      ]);
      // The platform administrator sees 102 as a source.
      expect(pairs(await suggest([SEED_PRODUCT_102_ID, SEED_PRODUCT_101_ID]))).toEqual([
        [SEED_PRODUCT_103_ID, [SEED_PRODUCT_102_ID, SEED_PRODUCT_101_ID]],
        [SEED_PRODUCT_102_ID, [SEED_PRODUCT_101_ID]],
      ]);
    });
  });
});
