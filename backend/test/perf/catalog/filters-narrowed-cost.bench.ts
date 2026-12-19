// perf-weight: fast — not yet measured on the CI runner; ~15 s on a loaded dev box at the default corpus.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { tapStatements } from '../../helpers/statement-tap.js';
import { countFacets } from '../../../../packages/modules/catalog/src/backend/services/facet-counts.js';

/**
 * What `GET /catalog/filters` costs once the listing's category and selection
 * narrow it (issue #1380).
 *
 * The counts are disjunctive — each facet under every selection but its own —
 * and that is computed in memory over the one product read the panel already
 * made, so the selection costs no statement. What this holds:
 *
 *  - **B1** — the statement count is the same with 0, 1 and 3 selected values,
 *    and a category adds a constant (the category lookup and the walk of its
 *    subtree, one statement per level: two for a leaf), never something
 *    proportional to the selection or to the number of facets. The scope-row
 *    reads are chunked by id (`inIdChunks`), so a read past a chunk's size
 *    costs one more statement per chunk: the default corpus stays inside one,
 *    so the counts compare like with like;
 *  - a category request reads no more rows than the unnarrowed one, which the
 *    category's `exists` in the product statement makes true by construction;
 *  - for orientation only, not a gate: the in-memory counting at 10 000
 *    products × 20 filterable attributes × 3 selections.
 *
 * ## The corpus
 *
 * `PERF_CORPUS_SIZE` products bound to `pl_retail`, every third in one
 * category, carrying the seed's two filterable attributes (`color`,
 * `material`) in cycling values.
 *
 * Tuning knobs (env):
 *   PERF_CORPUS_SIZE      — products to seed (default 3000)
 *   PERF_FILTERS_MS       — per-request budget (default 3000)
 *   PERF_RUN              — set to 'true' to run at all
 */

const corpusSize = Number(process.env['PERF_CORPUS_SIZE'] ?? '3000');
const requestBudgetMs = Number(process.env['PERF_FILTERS_MS'] ?? '3000');
const shouldRun = process.env['PERF_RUN'] === 'true';

const SKU_PREFIX = 'I1380P-';
const CATEGORY_SLUG = 'i1380-perf-third';
const HEADERS = { 'x-sales-channel': 'pl_retail' };

const CATEGORY = `filter%5Bcategory%5D=${CATEGORY_SLUG}`;
const SCENARIOS: ReadonlyArray<{ name: string; query: string }> = [
  { name: 'whole catalogue', query: '' },
  { name: 'category', query: CATEGORY },
  { name: 'category + 1 selection', query: `${CATEGORY}&filter%5Battr.color%5D=red` },
  {
    name: 'category + 3 selections',
    query: `${CATEGORY}&filter%5Battr.color%5D=red&filter%5Battr.color%5D=blue&filter%5Battr.material%5D=steel`,
  },
  { name: 'q', query: `q=${SKU_PREFIX}` },
  { name: 'q + category', query: `q=${SKU_PREFIX}&${CATEGORY}` },
  { name: 'q + category + 1 selection', query: `q=${SKU_PREFIX}&${CATEGORY}&filter%5Battr.color%5D=red` },
  {
    name: 'q + category + 3 selections',
    query: `q=${SKU_PREFIX}&${CATEGORY}&filter%5Battr.color%5D=red&filter%5Battr.color%5D=blue&filter%5Battr.material%5D=steel`,
  },
];

describe.skipIf(!shouldRun)('catalog filters — the cost of a narrowed count (issue #1380)', () => {
  let h: BackendServerHandle;
  let originalBackend: string | undefined;

  beforeAll(async () => {
    originalBackend = process.env['CATALOG_SEARCH_BACKEND'];
    // The Postgres arm is the subject: the index's adds one search call and
    // no statement.
    process.env['CATALOG_SEARCH_BACKEND'] = 'postgres';
    h = await setupBackendServer();
    const conn = h.em().getConnection();
    const retail = await h.em().findOneOrFail(SalesChannel, { code: 'pl_retail' });
    await conn.execute(
      `insert into products
         (id, sku, slug, type, status, name, description, visibility,
          attribute_values, allowed_organization_ids, created_at, updated_at)
       select gen_random_uuid(),
              ? || lpad(g::text, 7, '0'),
              lower(?) || lpad(g::text, 7, '0'),
              'simple', 'active',
              jsonb_build_object('en-US', 'Perf product ' || g),
              jsonb_build_object('en-US', 'Synthetic product for the filters bench.'),
              'public',
              jsonb_build_object(
                'color', (array['red', 'blue', 'green', 'black'])[1 + g % 4],
                'material', (array['steel', 'aluminium', 'plastic'])[1 + g % 3]),
              '[]'::jsonb, now(), now()
         from generate_series(0, ? - 1) as g`,
      [SKU_PREFIX, SKU_PREFIX, corpusSize],
    );
    await conn.execute(
      `insert into sales_channel_products (sales_channel_id, product_id)
       select ?::uuid, id from products where sku like ?`,
      [retail.id, `${SKU_PREFIX}%`],
    );
    const category = await conn.execute<Array<{ id: string }>>(
      `insert into categories (id, slug, name, sort_order, is_active, created_at, updated_at)
       values (gen_random_uuid(), ?, ?::jsonb, 0, true, now(), now())
       returning id`,
      [CATEGORY_SLUG, JSON.stringify({ 'en-US': 'Filters bench' })],
    );
    await conn.execute(
      `insert into product_categories (product_id, category_id)
       select id, ?::uuid from products
        where sku like ? and substring(sku from ${SKU_PREFIX.length + 1})::int % 3 = 0`,
      [category[0]!.id, `${SKU_PREFIX}%`],
    );
    await conn.execute('analyze products');
    await conn.execute('analyze sales_channel_products');
    await conn.execute('analyze product_categories');
  }, 10 * 60_000);

  afterAll(async () => {
    if (originalBackend === undefined) delete process.env['CATALOG_SEARCH_BACKEND'];
    else process.env['CATALOG_SEARCH_BACKEND'] = originalBackend;
    await teardownBackendServer(h);
  });

  async function measure(query: string): Promise<{ statements: number; categoryStatements: number; ms: number }> {
    const url = `/api/v1/catalog/filters${query === '' ? '' : `?${query}`}`;
    // Warm the caches a first request fills (attribute views, channel rows),
    // so the count is the steady state's.
    await h.app.inject({ method: 'GET', url, headers: HEADERS });
    let statements = 0;
    let categoryStatements = 0;
    const untap = tapStatements(h.em(), (statement) => {
      statements += 1;
      if (/from "categories"/.test(statement.sql)) categoryStatements += 1;
      if (process.env['PERF_PRINT_STATEMENTS'] === 'true') console.log(`[${query}] ${statement.sql.slice(0, 140)}`);
    });
    const start = performance.now();
    const res = await h.app.inject({ method: 'GET', url, headers: HEADERS });
    const ms = performance.now() - start;
    untap();
    expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
    return { statements, categoryStatements, ms };
  }

  it('B1 — the statement count does not grow with the selection; a category adds a constant', async () => {
    const results = new Map<string, { statements: number; categoryStatements: number; ms: number }>();
    for (const scenario of SCENARIOS) results.set(scenario.name, await measure(scenario.query));
    console.table(
      [...results].map(([name, r]) => ({ scenario: name, statements: r.statements, ms: Math.round(r.ms) })),
    );

    const s = (name: string): number => results.get(name)!.statements;
    expect(s('category + 1 selection')).toBe(s('category'));
    expect(s('category + 3 selections')).toBe(s('category'));
    expect(s('q + category + 1 selection')).toBe(s('q + category'));
    expect(s('q + category + 3 selections')).toBe(s('q + category'));
    // The category's own cost: its lookup and one walk of a leaf's children,
    // the same with or without a text query, and nothing else.
    for (const [name, r] of results) {
      expect(r.categoryStatements, name).toBe(name.includes('category') ? 2 : 0);
    }
    expect(s('category') - s('whole catalogue')).toBe(2);
    expect(s('q + category') - s('q')).toBe(2);
    for (const [name, r] of results) expect(r.ms, name).toBeLessThan(requestBudgetMs);
  }, 120_000);

  it('counts 10 000 products × 20 attributes × 3 selections in memory (orientation)', () => {
    const attributes = Array.from({ length: 20 }, (_, i) => ({ key: `a${i}`, valueType: 'enum' as const }));
    const products = Array.from({ length: 10_000 }, (_, p) =>
      // `a0` and `a5` vary independently, so the selection leaves a seventh of
      // a seventh of the products passing both.
      Object.fromEntries(attributes.map((a, i) => [a.key, `v${Math.floor(p / 7 ** (i % 3)) % 7}`])),
    );
    const selected = { a0: ['v1', 'v2'], a5: ['v3'] };
    const start = performance.now();
    const result = countFacets(attributes, products, selected);
    const ms = performance.now() - start;
    console.log(`[filters-narrowed-cost] in-memory counting: ${ms.toFixed(1)} ms`);
    expect(result.size).toBe(20);
  });
});
