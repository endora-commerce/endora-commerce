import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Category, Product } from '../../helpers/package-entities.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';
import { clearValueOverrides } from '../../helpers/product-scope-fixture.js';
import { seedScopedValues } from '../../helpers/scoped-values.js';
import { assignCategoriesToRestrictedChannels } from '../../helpers/category-channel-assignment.js';

/**
 * T046 — `GET /catalog/filters` returns only attributes where `isFilterable=true`.
 * Non-filterable ProductAttributes must never appear in the filter panel (FR-005).
 */

interface FilterDef {
  attributeKey: string;
  label: string;
  valueType: 'string' | 'number' | 'boolean' | 'enum' | 'date';
  options?: { value: string; label: string; count: number }[];
  range?: { min: number; max: number };
}

describe('GET /api/v1/catalog/filters — filterable attributes only', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();

  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('returns the filterable attribute definitions', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/filters', headers: { 'x-sales-channel': 'pl_retail' } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: FilterDef[] };
    expect(Array.isArray(body.data)).toBe(true);
    // Seed data (T093) provisions 10 filterable attributes.
    expect(body.data.length).toBeGreaterThan(0);
    for (const f of body.data) {
      expect(typeof f.attributeKey).toBe('string');
      expect(typeof f.label).toBe('string');
      expect(['string', 'number', 'boolean', 'enum', 'date']).toContain(f.valueType);
    }
  });

  it('excludes an attribute toggled to isFilterable=false', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/filters', headers: { 'x-sales-channel': 'pl_retail' } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: FilterDef[] };
    const keys = body.data.map((f) => f.attributeKey);
    // Seed data includes an attribute `internal_sku_notes` that is searchable but not filterable.
    expect(keys).not.toContain('internal_sku_notes');
  });

  /**
   * Issue #1326 — `?q=` counts over the products the text query matches. The
   * Postgres arm is pinned here (the index's arm hands this same service the
   * ids it matched — `test/unit/catalog/public-filters-query.test.ts`).
   */
  describe('narrowed by a text query', () => {
    const HEADERS = { 'x-sales-channel': 'pl_retail' };
    let originalBackend: string | undefined;

    beforeAll(() => {
      originalBackend = process.env['CATALOG_SEARCH_BACKEND'];
      process.env['CATALOG_SEARCH_BACKEND'] = 'postgres';
    });

    afterAll(() => {
      if (originalBackend === undefined) delete process.env['CATALOG_SEARCH_BACKEND'];
      else process.env['CATALOG_SEARCH_BACKEND'] = originalBackend;
    });

    it('offers no facet at all for a query nothing matches', async () => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/filters?q=${encodeURIComponent('łożysko-zzz-no-such-product')}`,
        headers: HEADERS,
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { data: FilterDef[] }).data).toEqual([]);
    });

    it('counts no option above the number of products the query lists', async () => {
      const all = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/products?limit=1', headers: HEADERS });
      const sku = (all.json() as { data: { sku: string }[] }).data[0]?.sku;
      expect(sku, 'the seed lists no product').toBeDefined();

      const listed = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/products?limit=200&q=${encodeURIComponent(sku!)}`,
        headers: HEADERS,
      });
      const matched = (listed.json() as { data: unknown[] }).data.length;
      expect(matched).toBeGreaterThan(0);

      const narrowed = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/filters?q=${encodeURIComponent(sku!)}`,
        headers: HEADERS,
      });
      expect(narrowed.statusCode).toBe(200);
      const unfiltered = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/filters', headers: HEADERS });

      const counts = (body: string): Map<string, number> =>
        new Map(
          (JSON.parse(body) as { data: FilterDef[] }).data.flatMap((f) =>
            (f.options ?? []).map((o) => [`${f.attributeKey}=${o.value}`, o.count] as const),
          ),
        );
      const narrowedCounts = counts(narrowed.body);
      const unfilteredCounts = counts(unfiltered.body);
      for (const [option, count] of narrowedCounts) {
        expect(count, option).toBeLessThanOrEqual(matched);
        expect(count, option).toBeLessThanOrEqual(unfilteredCounts.get(option) ?? 0);
      }
      const total = (m: Map<string, number>): number => [...m.values()].reduce((a, b) => a + b, 0);
      expect(total(narrowedCounts), 'the counts were taken over the whole catalogue').toBeLessThan(
        total(unfilteredCounts),
      );
    });
  });

  /**
   * Issue #1380 — a category page counted the whole catalogue, and a selected
   * filter narrowed no other facet. The counts take the listing's own
   * narrowing now — `filter[category]` and `filter[attr.<key>]`, read by the
   * listing's parser — and a facet's options are counted under every selection
   * **but its own**. The parity case below is the definition: an option's
   * count is the number of products `GET /catalog/products` lists once that
   * option is added to the selection.
   *
   * The fixture, under categories of its own, so nothing the harness seeded is
   * counted: ROOT holds two products directly, a public one in each colour,
   * plus one restricted to the test buyer's organisation; CHILD (active) two
   * more; DEAD, an inactive child of ROOT, one; OTHER, a root of its own, one.
   * One ROOT product carries a finish overridden on `pl_retail`.
   */
  describe('narrowed by the listing’s category and attribute filters (issue #1380)', () => {
    const HEADERS = { 'x-sales-channel': 'pl_retail' };
    const BUYER = { b2b_session: 'stub-customer-session' };
    const ADMIN = { b2b_session: 'stub-admin-session' };
    const RUN = minimumFixtureRun();
    const ROOT = `i1380-root-${RUN}`;
    const CHILD = `i1380-child-${RUN}`;
    const DEAD = `i1380-dead-${RUN}`;
    const OTHER = `i1380-other-${RUN}`;
    const FINISH = `i1380_finish_${RUN}`;
    const productIds: string[] = [];
    let originalBackend: string | undefined;

    interface Seed {
      category: string;
      values: Record<string, unknown>;
      visibility?: 'public' | 'organization_restricted';
    }
    const SEEDS: Seed[] = [
      { category: ROOT, values: { color: 'red', material: 'steel', [FINISH]: 'matte' } },
      { category: ROOT, values: { color: 'red', material: 'aluminium', [FINISH]: 'matte' } },
      { category: ROOT, values: { color: 'blue', material: 'plastic' } },
      { category: CHILD, values: { color: 'blue', material: 'steel', [FINISH]: 'gloss' } },
      { category: CHILD, values: { color: 'green', material: 'plastic' } },
      { category: DEAD, values: { color: 'purple', material: 'steel' } },
      { category: OTHER, values: { color: 'orange', material: 'steel' } },
      { category: ROOT, values: { color: 'red', material: 'plastic' }, visibility: 'organization_restricted' },
    ];

    beforeAll(async () => {
      originalBackend = process.env['CATALOG_SEARCH_BACKEND'];
      process.env['CATALOG_SEARCH_BACKEND'] = 'postgres';
      const em = h.em();
      const conn = em.getConnection();
      const retail = await em.findOneOrFail(SalesChannel, { code: 'pl_retail' });

      const attr = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/attributes',
        payload: {
          key: FINISH,
          label: { 'en-US': 'Finish', 'pl-PL': 'Wykończenie' },
          type: 'input',
          isSearchable: false,
          isFilterable: true,
          isVariantAxis: false,
          isVisibleOnProductPage: true,
          scopable: true,
        },
        cookies: ADMIN,
      });
      expect(attr.statusCode, attr.body).toBe(201);

      const categoryId = new Map<string, string>();
      for (const [slug, parent, isActive] of [
        [ROOT, null, true],
        [CHILD, ROOT, true],
        [DEAD, ROOT, false],
        [OTHER, null, true],
      ] as const) {
        const category = em.create(Category, {
          ...(parent !== null ? { parentCategoryId: categoryId.get(parent)! } : {}),
          name: `Issue 1380 ${slug}`,
          slug,
          isActive,
        });
        await em.persist(category).flush();
        categoryId.set(slug, category.id);
      }
      // Issue #2680 — seeded directly, so not bound to the harness's channels by the create path.
      await assignCategoriesToRestrictedChannels(em, [...categoryId.values()]);

      const products = SEEDS.map((seed, i) =>
        em.create(Product, {
          sku: `I1380-${RUN}-${i}`,
          slug: `i1380-${RUN}-${i}`,
          type: 'simple',
          status: 'active',
          name: `Issue 1380 product ${i}`,
          description: 'Facet fixture.',
          visibility: seed.visibility ?? 'public',
          allowedOrganizationIds: seed.visibility === 'organization_restricted' ? [TEST_ORGANIZATION_ID] : [],
          attributeValues: seed.values,
        }),
      );
      await em.persist(products).flush();
      for (const [i, product] of products.entries()) {
        productIds.push(product.id);
        await conn.execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [
          retail.id,
          product.id,
        ]);
        await conn.execute(`insert into product_categories (product_id, category_id) values (?, ?)`, [
          product.id,
          categoryId.get(SEEDS[i]!.category)!,
        ]);
      }
      // C6 — the first product's finish is `gloss` on this channel.
      await seedScopedValues(h.em().fork(), products[0]!.id, [
        { field: `attribute:${FINISH}`, scope: { level: 'channel', channelId: retail.id }, value: 'gloss' },
      ]);
    }, 60_000);

    afterAll(async () => {
      if (originalBackend === undefined) delete process.env['CATALOG_SEARCH_BACKEND'];
      else process.env['CATALOG_SEARCH_BACKEND'] = originalBackend;
      await clearValueOverrides(h.em(), productIds);
      // The attribute stays (the fixture references it), but stops being a filter.
      await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/catalog/attributes/${FINISH}`,
        payload: { isFilterable: false },
        cookies: ADMIN,
      });
    });

    const query = (params: Array<[string, string]>): string =>
      params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

    async function filters(
      params: Array<[string, string]>,
      cookies?: Record<string, string>,
    ): Promise<FilterDef[]> {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/filters?${query(params)}`,
        headers: HEADERS,
        ...(cookies ? { cookies } : {}),
      });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: FilterDef[] }).data.filter((f) => !f.attributeKey.startsWith('cf.'));
    }

    async function listed(params: Array<[string, string]>): Promise<string[]> {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/products?limit=200&${query(params)}`,
        headers: HEADERS,
      });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: Array<{ id: string }> }).data.map((p) => p.id);
    }

    const countsOf = (defs: FilterDef[], key: string): Record<string, number> =>
      Object.fromEntries((defs.find((d) => d.attributeKey === key)?.options ?? []).map((o) => [o.value, o.count]));

    it('C1 — counts only the category’s products', async () => {
      const defs = await filters([['filter[category]', ROOT]]);
      const colors = countsOf(defs, 'color');
      expect(colors['orange'], 'a product of another category was counted').toBeUndefined();
      expect(colors).toEqual({ red: 2, blue: 2, green: 1 });
    });

    it('C2 — counts the active subtree, as the listing lists it, and no inactive branch', async () => {
      const defs = await filters([['filter[category]', ROOT]]);
      const total = Object.values(countsOf(defs, 'color')).reduce((a, b) => a + b, 0);
      const ids = await listed([['filter[category]', ROOT]]);
      expect(total).toBe(ids.length);
      expect(countsOf(defs, 'color')['purple'], 'the inactive child was counted').toBeUndefined();
      expect(countsOf(await filters([['filter[category]', CHILD]]), 'color')).toEqual({ blue: 1, green: 1 });
    });

    it('C3 — an unknown category leaves no product facet', async () => {
      expect(await filters([['filter[category]', `i1380-no-such-${RUN}`]])).toEqual([]);
      expect(await filters([['filter[category]', DEAD]])).toEqual([]);
    });

    it.each([
      ['without a text query', [] as Array<[string, string]>],
      ['with a text query', [['q', `I1380-${RUN}`]] as Array<[string, string]>],
    ])('C4 — each option counts what the listing lists with it as its facet’s only selection (%s)', async (_label, text) => {
      const selection: Record<string, string[]> = { color: ['red', 'blue'], material: ['steel', 'plastic'] };
      const params = (sel: Record<string, string[]>): Array<[string, string]> => [
        ...text,
        ['filter[category]', ROOT],
        ...Object.entries(sel).flatMap(([k, vs]) => vs.map((v) => [`filter[attr.${k}]`, v] as [string, string])),
      ];
      const defs = await filters(params(selection));
      expect(defs.length).toBeGreaterThan(0);
      let compared = 0;
      for (const def of defs) {
        for (const option of def.options ?? []) {
          const ids = await listed(params({ ...selection, [def.attributeKey]: [option.value] }));
          expect(option.count, `${def.attributeKey}=${option.value}`).toBe(ids.length);
          compared += 1;
        }
      }
      expect(compared).toBeGreaterThan(3);
      // The selection narrows the other facets: `color` is counted under steel/plastic only.
      expect(countsOf(defs, 'color')).toEqual({ red: 1, blue: 2, green: 1 });
    });

    it('C4 — a selected option nothing carries any more is returned at 0', async () => {
      const defs = await filters([
        ['filter[category]', ROOT],
        ['filter[attr.color]', 'green'],
        ['filter[attr.material]', 'aluminium'],
      ]);
      expect(countsOf(defs, 'material')['aluminium']).toBe(0);
      expect(countsOf(defs, 'color')['green']).toBe(0);
    });

    it('C4 — a selected value the attribute cannot take is not echoed', async () => {
      // `color` is an enum whose definition offers red, green and blue.
      const defs = await filters([
        ['filter[category]', ROOT],
        ['filter[attr.color]', 'Buy-now-at-evil.example'],
        ['filter[attr.color]', 'green'],
      ]);
      const colors = countsOf(defs, 'color');
      expect(colors['Buy-now-at-evil.example']).toBeUndefined();
      expect(colors['green']).toBe(1);
    });

    it('C5 — a key that is not filterable is refused as the listing refuses it', async () => {
      const params: Array<[string, string]> = [
        ['filter[category]', ROOT],
        ['filter[attr.internal_sku_notes]', 'x'],
      ];
      const counted = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/filters?${query(params)}`, headers: HEADERS });
      const listing = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products?${query(params)}`, headers: HEADERS });
      expect(listing.statusCode).toBe(400);
      expect(counted.statusCode).toBe(400);
      const codeOf = (body: string) => (JSON.parse(body) as { error: { code: string } }).error.code;
      expect(codeOf(counted.body)).toBe(codeOf(listing.body));
    });

    it('C6 — counts the channel’s override under a category', async () => {
      expect(countsOf(await filters([['filter[category]', ROOT]]), FINISH)).toEqual({ gloss: 2, matte: 1 });
      const glossy = await filters([['filter[category]', ROOT], [`filter[attr.${FINISH}]`, 'gloss']]);
      expect(countsOf(glossy, 'color')).toEqual({ red: 1, blue: 1 });
    });

    it('A2 — a product allow-listed for an organisation is counted for its buyer, not for a guest', async () => {
      const params: Array<[string, string]> = [
        ['filter[category]', ROOT],
        ['filter[attr.material]', 'plastic'],
      ];
      expect(countsOf(await filters(params), 'color')).toEqual({ blue: 1, green: 1 });
      expect(countsOf(await filters(params, BUYER), 'color')).toEqual({ red: 1, blue: 1, green: 1 });
    });
  });
});
