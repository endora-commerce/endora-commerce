// perf-weight: heavy — a 50 000-product catalogue with 150 000 variants in three currencies; minutes of fixture and builds.
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { Redis } from 'ioredis';
import { Meilisearch } from 'meilisearch';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SEARCH_INDEX_PRODUCTS_SYNCED_EVENT,
  type AdminProductVisibilityScope,
  type PriceBookWritePort,
  type SearchIndexProductsSyncedEvent,
} from '@endora-commerce/contracts';
import { SalesChannel, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ensureBaseBookSql } from '../../helpers/price-book-sql.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  ADMIN,
  call,
  clearConfiguration,
  clearFlags,
  flagsOf,
  forgetTestRoles,
  roleWith,
  scopePort,
  settleFlags,
  waitForMark,
} from '../../integration/product_visibility_rules/fixtures.js';
import { clearWebsiteRules, createChannel, websiteRules } from '../../integration/product_visibility_rules/website-rule-fixtures.js';
import { indexUidFor } from '../../../../packages/modules/search/src/backend/services/search-indexer.js';
import {
  createQueuedSearchIndexSync,
  createRedisSearchIndexSyncStore,
  runSearchIndexSyncPass,
  type SearchIndexSync,
  type SearchIndexSyncPassResult,
  type SearchIndexSyncStore,
} from '../../../../packages/modules/search/src/backend/services/search-index-sync.js';

/**
 * Spec 202 T035 (research R-5, R-16; SC-007, SC-008) — the catalogue-price flags at scale.
 *
 * Measures, on `PERF_PRODUCTS` products (default 50 000) of which every third is configurable
 * with `PERF_VARIANTS_PER` variants (default 9: 150 000 variants), base-priced in PLN, EUR and
 * USD (the variants inherit), with one product in seven unpriced and one in five at zero:
 *
 *  * a whole rebuild per currency (budget ≤ 150 s, FR-062 / SC-008);
 *  * a targeted price change, from the write to the flags reflecting it (budget ≤ 60 s);
 *  * the predicate in isolation: count and first page of `products` unrestricted vs restricted,
 *    p95 (budget: restricted ≤ unrestricted + 50 ms and ≤ 300 ms, R-16);
 *  * the same budget over HTTP on the catalog admin list (T098): first page, deep page, counts,
 *    search, select-all, global search and the bulk-operation list (first and a deep page, over
 *    `PERF_BULK_OPERATIONS` operations, default 2 000), the platform administrator against a role mapped to a
 *    category — each asserted to answer a non-empty result (smaller than the administrator's, but
 *    for global search's capped hit list) before it is timed;
 *  * a website-rule attach on an empty channel: products evaluated per second (preview) and
 *    admitted per second (apply), recorded; the apply on `search`'s **queued** index path (R-22),
 *    asserted < 300 s, with the dispatch of `sales_channels.membership_changed` timed per
 *    subscriber (T114);
 *  * with `PERF_MEILI=true` (a reachable Meilisearch at `MEILISEARCH_URL`, four channels): the same
 *    attach followed by the index catch-up — `runSearchIndexSyncPass` driven until the pending set
 *    is empty — asserted ≤ 300 s from the rule confirm (FR-061 / SC-005 end to end; R-22's 60 s
 *    commit and 4 min catch-up targets are recorded, not asserted);
 *  * SC-008's other half: while a currency rebuilds after a designation change, no product that
 *    qualifies only through that currency is visible (the scope drops it).
 *
 * Recorded, not run in CI (`PERF_RUN=true`). Numbers go to research.md R-5 / R-16 / R-22.
 */
const shouldRun = process.env['PERF_RUN'] === 'true';
const liveMeili = process.env['PERF_MEILI'] === 'true';
const meilisearchHost = process.env['MEILISEARCH_URL'] ?? 'http://localhost:7700';
const meilisearchKey = process.env['MEILISEARCH_API_KEY'] ?? 'devMasterKeyChangeMe';
/** The channel count the live catch-up runs at (R-22's estimate and target: 4 channels). */
const LIVE_CHANNELS = 4;
/**
 * The regression bound on `search`'s mean dispatch of one `sales_channels.membership_changed`
 * on the queued path (R-22: a mark, not a Meilisearch wait). From T117 (2026-12-01, 50 000
 * products, 34 288 admissions): 0.284 / 0.285 ms in two runs, 0.255 – 0.341 ms with a live
 * Meilisearch, 0.67 – 0.78 ms in a cold 1 500-product run — so 1.5 ms leaves twice the cold mean
 * and fails a return to a per-product index write (262 ms live, 8.4 ms with no engine answering).
 */
const SEARCH_DISPATCH_MEAN_BOUND_MS = 1.5;
const productCount = Number(process.env['PERF_PRODUCTS'] ?? '50000');
const variantsPer = Number(process.env['PERF_VARIANTS_PER'] ?? '9');
const iterations = Number(process.env['PERF_ITERATIONS'] ?? '100');
const CURRENCIES = ['PLN', 'EUR', 'USD'] as const;

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
}

describe.skipIf(!shouldRun)('product visibility — flags and predicate at scale (spec 202, T035)', () => {
  let h: BackendServerHandle;
  let productIds: string[];
  const sql = <T>(s: string, p: unknown[] = []) => h.em().getConnection().execute<T[]>(s, p);
  const results: Record<string, number> = {};
  /** What is not a number: the per-index breakdown, whether the storefront revalidator was on. */
  const notes: Record<string, unknown> = {};
  // Spec 202 R-22 (T114) — `search`'s queued index path, built on the harness's Redis under a
  // per-run key prefix; this file drives the drain itself (`runSearchIndexSyncPass`).
  const KEY_PREFIX = `search:index_sync:bench:${randomUUID().slice(0, 8)}:`;
  let store: SearchIndexSyncStore | undefined;
  let queued: SearchIndexSync | undefined;
  let redis: Redis;
  const cradle = () => h.container.cradle as unknown as Record<string, unknown>;
  const emFactory = () => (cradle()['emFactory'] as () => EntityManager)();
  const clearIndexSyncKeys = async (): Promise<void> => {
    const keys = await redis.keys(`${KEY_PREFIX}*`);
    if (keys.length > 0) await redis.del(keys);
  };
  const pendingCount = async (): Promise<number> => redis.zcard(`${KEY_PREFIX}pending`);

  /**
   * Times each subscriber of `sales_channels.membership_changed` apart — `search`'s mark and
   * `catalog`'s page revalidation — by wrapping the method each subscription reaches through the
   * cradle per event, not the bus. Answers a restore.
   */
  const timeSubscribers = (into: Record<string, { ms: number; calls: number }>): (() => void) => {
    const wrap = <T extends object>(name: string, target: T, method: string): (() => void) => {
      const record = (into[name] = { ms: 0, calls: 0 });
      const original = (target as Record<string, (...args: unknown[]) => unknown>)[method]!;
      (target as Record<string, unknown>)[method] = async (...args: unknown[]) => {
        const t = performance.now();
        try {
          return await original.apply(target, args);
        } finally {
          record.ms += performance.now() - t;
          record.calls += 1;
        }
      };
      return () => {
        delete (target as Record<string, unknown>)[method];
      };
    };
    const restores = [
      wrap('search', h.search.subscriber, 'onSalesChannelMembershipChanged'),
      wrap('catalog', cradle()['catalogProductPageRevalidation'] as object, 'membershipChanged'),
    ];
    return () => restores.forEach((restore) => restore());
  };

  // A stand-in storefront for `catalog`'s page revalidation: it records the tags each call drops,
  // so the revalidation runs its production path (not the early return of an unconfigured
  // revalidator) and the live case can see the listing drop after the index caught up.
  const revalidated: string[][] = [];
  let storefront: Server;
  const storefrontEnv = { base: process.env['STOREFRONT_BASE_URL'], secret: process.env['REVALIDATE_SECRET'] };

  beforeAll(async () => {
    storefront = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        try {
          revalidated.push((JSON.parse(body) as { tags: string[] }).tags);
        } catch {
          revalidated.push([]);
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"revalidated":true}');
      });
    });
    await new Promise<void>((resolve) => storefront.listen(0, '127.0.0.1', resolve));
    process.env['STOREFRONT_BASE_URL'] = `http://127.0.0.1:${(storefront.address() as { port: number }).port}`;
    process.env['REVALIDATE_SECRET'] = 'pvr-bench';
    if (liveMeili) {
      process.env['MEILISEARCH_URL'] = meilisearchHost;
      process.env['MEILISEARCH_API_KEY'] = meilisearchKey;
    }
    // The registration is substituted before the harness composes; its store is built on the
    // harness's own Redis once that exists (marks made while it composes are dropped).
    const lateSync: SearchIndexSync = {
      mode: 'queued',
      mark: async (ids, options) => {
        if (queued !== undefined) await queued.mark(ids, options);
      },
      exclusive: (reason, work, options) =>
        queued !== undefined ? queued.exclusive(reason, work, options) : work({ isLeaseLost: () => false }),
      markSettingsDirty: async () => queued?.markSettingsDirty(),
      // Issue #2680 — the channel's category scope, kept in the same store once it exists.
      categoryScope: async (channelId) => queued?.categoryScope(channelId),
      recordCategoryScope: async (channelId, restricted) => queued?.recordCategoryScope(channelId, restricted),
      close: async () => queued?.close(),
    };
    h = await setupBackendServer({ moduleOverrides: { searchIndexSync: lateSync } });
    store = createRedisSearchIndexSyncStore(h.redis, { keyPrefix: KEY_PREFIX });
    queued = createQueuedSearchIndexSync({ store });
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    await clearConfiguration(h);
    await clearFlags(h);
    const stamp = Date.now();
    await sql(
      `insert into "currencies" ("code", "label", "symbol", "is_default", "is_active", "sort_order", "created_at", "updated_at")
       values ('USD', 'US dollar', '$', false, true, 9, now(), now()) on conflict ("code") do update set "is_active" = true`,
    );
    await sql(
      `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "visibility", "attribute_values", "created_at", "updated_at")
       select gen_random_uuid(), 'PVR-' || ? || '-' || g, 'pvr-' || ? || '-' || g,
              case when g % 3 = 0 then 'configurable' else 'simple' end, 'active', 'x', 'x', 'public', '{}'::jsonb, now(), now()
         from generate_series(1, ?) g`,
      [stamp, stamp, productCount],
    );
    productIds = (await sql<{ id: string }>(`select "id" from "products" where "sku" like ? order by "sku"`, [`PVR-${stamp}-%`])).map((r) => r.id);
    await sql(
      `insert into "product_variants" ("id", "parent_product_id", "sku", "variant_attribute_values", "created_at", "updated_at")
       select gen_random_uuid(), p."id", p."sku" || '-v' || v, '{}'::jsonb, now(), now()
         from "products" p cross join generate_series(1, ?) v
        where p."sku" like ? and p."type" = 'configurable'`,
      [variantsPer, `PVR-${stamp}-%`],
    );
    for (const [i, code] of CURRENCIES.entries()) {
      const base = await ensureBaseBookSql(h.em(), code);
      // Every product priced except one in seven; one in five at zero.
      await sql(
        `insert into "price_list_matrix_entries" ("id", "price_list_id", "product_id", "min_quantity", "price_type", "amount", "created_at", "updated_at")
         select gen_random_uuid(), ?, p, 1, 'fixed',
                case when n % 5 = ? then 0 else (10 + random() * 990)::numeric(14,4) end, now(), now()
           from unnest(?::uuid[]) with ordinality as t(p, n) where n % 7 <> ?`,
        [base, i, `{${productIds.join(',')}}`, i],
      );
    }
    // A catalogue of this size has planner statistics in production. Without this, the first
    // restricted list request after the fixture took 32 – 36 s in two runs (T098); with it, none
    // passed 0.25 s.
    await sql(`analyze "products", "product_variants", "price_list_matrix_entries"`);
  }, 60 * 60_000);

  afterAll(async () => {
    // eslint-disable-next-line no-console -- a benchmark reports what it measured.
    console.log('[pvr-bench]', JSON.stringify({ productCount, variantsPer, ...results, ...notes }));
    await clearIndexSyncKeys();
    await queued?.close();
    redis.disconnect();
    await clearConfiguration(h);
    await clearFlags(h);
    forgetTestRoles();
    await teardownBackendServer(h);
    // Last, so a revalidation the teardown still sends finds the stand-in storefront listening.
    await new Promise<void>((resolve) => storefront.close(() => resolve()));
    for (const [name, value] of [
      ['STOREFRONT_BASE_URL', storefrontEnv.base],
      ['REVALIDATE_SECRET', storefrontEnv.secret],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('builds each currency inside the rebuild bound (≤ 150 s)', async () => {
    await flagsOf(h).requestRebuild([...CURRENCIES]);
    for (const code of CURRENCIES) {
      const started = Date.now();
      expect(await flagsOf(h).rebuildCurrency(code)).toBe(true);
      results[`rebuild_${code}_ms`] = Date.now() - started;
      expect(results[`rebuild_${code}_ms`]).toBeLessThan(150_000);
    }
  }, 30 * 60_000);

  it('reflects a targeted price change inside the targeted bound (≤ 60 s)', async () => {
    const target = productIds[1]!;
    const write = (h.container as unknown as { resolve<T>(n: string): T }).resolve<PriceBookWritePort>('priceBookWritePort');
    const started = Date.now();
    await withSystemScope('pvr bench: targeted price change', () =>
      write.replaceBasePrices(target, { byCurrency: { PLN: { product: [{ minQuantity: 1, maxQuantity: null, amount: '0' }], variants: {} } } }),
    );
    await waitForMark(h, target);
    await settleFlags(h);
    results['targeted_ms'] = Date.now() - started;
    const [row] = await sql<{ has_positive: boolean }>(
      `select p."has_positive" from "product_catalogue_prices" p join "catalogue_price_generations" g
          on g."currency_code" = p."currency_code" and g."served_generation" = p."generation"
        where p."currency_code" = 'PLN' and p."product_id" = ?`,
      [target],
    );
    expect(row?.has_positive).toBe(false);
    expect(results['targeted_ms']).toBeLessThan(60_000);
  }, 10 * 60_000);

  it('the predicate costs the restricted list little (R-16)', async () => {
    const restricted: AdminProductVisibilityScope = {
      kind: 'restricted',
      roleId: 'bench',
      category: { id: 'bench', name: 'bench' },
      conditions: [],
    };
    const gens = await sql<{ currency_code: string; served_generation: number }>(`select "currency_code", "served_generation" from "catalogue_price_generations"`);
    const scope: AdminProductVisibilityScope = {
      ...restricted,
      conditions: gens
        .filter((g) => ['PLN', 'EUR'].includes(g.currency_code.trim()))
        .map((g) => ({ currencyCode: g.currency_code.trim(), threshold: g.currency_code.trim() === 'PLN' ? ('gt_zero' as const) : ('gte_zero' as const), generation: g.served_generation })),
    } as AdminProductVisibilityScope;
    const predicate = scopePort(h).productPredicate(scope, { productId: '"p"."id"' });
    if (predicate.kind !== 'sql') throw new Error('expected a sql predicate');
    // Unrestricted and restricted interleaved, so a background load weighs on both sides alike.
    const time = async (kind: string, unrestricted: string, restricted: string, params: unknown[]) => {
      const samples = { unrestricted: [] as number[], restricted: [] as number[] };
      for (let i = 0; i < iterations; i += 1) {
        for (const [who, statement, p] of [
          ['unrestricted', unrestricted, []],
          ['restricted', restricted, params],
        ] as const) {
          const started = performance.now();
          await sql(statement, [...p]);
          samples[who].push(performance.now() - started);
        }
      }
      results[`${kind}_unrestricted_p95_ms`] = p95(samples.unrestricted);
      results[`${kind}_restricted_p95_ms`] = p95(samples.restricted);
    };
    const where = `p."deleted_at" is null`;
    await time(
      'count',
      `select count(*) from "products" p where ${where}`,
      `select count(*) from "products" p where ${where} and (${predicate.fragment.sql})`,
      predicate.fragment.params,
    );
    await time(
      'page',
      `select p."id" from "products" p where ${where} order by p."id" limit 50 offset 20000`,
      `select p."id" from "products" p where ${where} and (${predicate.fragment.sql}) order by p."id" limit 50 offset 20000`,
      predicate.fragment.params,
    );
    for (const kind of ['count', 'page']) {
      const r = results[`${kind}_restricted_p95_ms`]!;
      const u = results[`${kind}_unrestricted_p95_ms`]!;
      expect(r, kind).toBeLessThanOrEqual(Math.max(u + 50, 0));
      expect(r, kind).toBeLessThanOrEqual(300);
    }
  }, 10 * 60_000);

  it('the catalog admin list over HTTP costs a restricted admin little (R-16, T098)', async () => {
    // A real restricted administrator: category (PLN > 0, EUR ≥ 0) mapped to a role holding the
    // fail-closed permission — the scope comes from the request, as in production.
    const category = await call(h, 'POST', '/categories', {
      payload: {
        name: `bench ${Date.now()}`,
        conditions: [
          { currencyCode: 'PLN', threshold: 'gt_zero' },
          { currencyCode: 'EUR', threshold: 'gte_zero' },
        ],
      },
    });
    expect([200, 201], JSON.stringify(category.body)).toContain(category.status);
    const role = await roleWith(h, ['rfqs:handle', 'catalog:read', 'catalog:write'], 'pvrb');
    const mapped = await call(h, 'PUT', `/role-mappings/${role.roleId}`, { payload: { target: { kind: 'category', categoryId: category.body.data.id } } });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    const [first] = await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [productIds[0]!]);
    // `PVR-<stamp>-1`: every product whose number starts with 1 (about a fifth of the corpus).
    const search = `${first!.sku.slice(0, first!.sku.lastIndexOf('-') + 1)}1`;
    const LIST = '/api/v1/admin/catalog/products';
    type Body = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- a bench reads whatever envelope the route answers
    // The bulk-operation list (review of #2388): a restricted caller sees only operations whose
    // selection holds no hidden product, a `not exists` over every selection id of every row. Half
    // the operations select 50 products the role sees (read from its own product list), half 50
    // consecutive products of the corpus, which holds hidden ones; each id an upper-case spelling
    // in one operation of four, as a stored payload may hold one.
    const visibleIds: string[] = [];
    for (let page = 0; visibleIds.length < 2_000; page += 1) {
      const res = await h.app.inject({ method: 'GET', url: `${LIST}?pageSize=50&page=${page}`, cookies: role.cookies });
      expect(res.statusCode, res.body).toBe(200);
      const rows = (res.json() as Body).data as Array<{ id: string }>;
      if (rows.length === 0) break;
      visibleIds.push(...rows.map((r) => r.id));
    }
    const BULK_OPERATIONS = Number(process.env['PERF_BULK_OPERATIONS'] ?? '2000');
    const selections = Array.from({ length: BULK_OPERATIONS }, (_, i) => {
      const from = (i * 50) % Math.max(1, (i % 2 === 0 ? visibleIds.length : productIds.length) - 50);
      const ids = (i % 2 === 0 ? visibleIds : productIds).slice(from, from + 50);
      return i % 4 === 1 ? ids.map((id) => id.toUpperCase()) : ids;
    });
    await sql(
      `insert into "catalog_bulk_operations" ("id", "type", "status", "requested_by_admin_user_id", "total", "processed", "payload", "created_at")
       select gen_random_uuid(), 'product_bulk_update', 'completed', ?, 50, 50,
              jsonb_build_object('productIds', s, 'fields', jsonb_build_object('status', 'active')), now() - make_interval(secs => n)
         from jsonb_array_elements(?::jsonb) with ordinality as t(s, n)`,
      [role.adminUserId, JSON.stringify(selections)],
    );
    await sql(`analyze "catalog_bulk_operations"`);
    const surfaces: Record<string, { method: 'GET' | 'POST'; url: string; payload?: unknown; total: (body: Body) => number }> = {
      first_page: { method: 'GET', url: `${LIST}?pageSize=50&page=0`, total: (b) => b.pagination.total },
      deep_page: { method: 'GET', url: `${LIST}?pageSize=50&page=400`, total: (b) => b.pagination.total },
      counts: { method: 'GET', url: `${LIST}?pageSize=1`, total: (b) => b.counts.all },
      search: { method: 'GET', url: `${LIST}?pageSize=50&page=0&q=${encodeURIComponent(search)}`, total: (b) => b.pagination.total },
      // Select-all refuses more than 10 000 ids, so it selects `PVR-<stamp>-12…` (about 1 100).
      select_all: { method: 'POST', url: `${LIST}/resolve-ids`, payload: { q: `${search}2` }, total: (b) => b.data.total },
      bulk_operations: { method: 'GET', url: '/api/v1/admin/catalog/bulk-operations?limit=25', total: (b) => b.pagination.total },
      bulk_operations_deep: { method: 'GET', url: '/api/v1/admin/catalog/bulk-operations?limit=25&offset=500', total: (b) => b.pagination.total },
      global_search: {
        method: 'GET',
        url: `/api/v1/admin/global-search?q=${encodeURIComponent(search)}&entityTypes=catalog.product&language=en&limit=12`,
        total: (b) => {
          const group = b.data.groups.find((g: { entityType: string }) => g.entityType === 'catalog.product');
          if (!group) throw new Error('global search answered no catalog.product group');
          return group.hits.length as number;
        },
      },
    };
    for (const [name, s] of Object.entries(surfaces)) {
      const request = (cookies: Record<string, string>) =>
        h.app.inject({ method: s.method, url: s.url, cookies, ...(s.payload !== undefined ? { payload: s.payload as never } : {}) });
      // Not an empty page or a deny: the restricted answer is a real, smaller result (#140's trap).
      const admin = await request(ADMIN);
      const restricted = await request(role.cookies);
      expect(admin.statusCode, admin.body).toBe(200);
      expect(restricted.statusCode, restricted.body).toBe(200);
      const adminTotal = s.total(admin.json());
      const restrictedTotal = s.total(restricted.json());
      expect(restrictedTotal, name).toBeGreaterThan(0);
      if (name !== 'global_search') expect(restrictedTotal, name).toBeLessThan(adminTotal);
      if (name.endsWith('_page') || name === 'search') expect(restricted.json().data, name).toHaveLength(50);
      results[`http_${name}_total_unrestricted`] = adminTotal;
      results[`http_${name}_total_restricted`] = restrictedTotal;
      // Interleaved, so a background load drifting during the run weighs on both sides alike.
      const samples = { unrestricted: [] as number[], restricted: [] as number[] };
      for (let i = 0; i < iterations; i += 1) {
        for (const [who, cookies] of [
          ['unrestricted', ADMIN],
          ['restricted', role.cookies],
        ] as const) {
          const started = performance.now();
          const res = await request(cookies);
          samples[who].push(performance.now() - started);
          expect(res.statusCode).toBe(200);
        }
      }
      results[`http_${name}_unrestricted_p95_ms`] = p95(samples.unrestricted);
      results[`http_${name}_restricted_p95_ms`] = p95(samples.restricted);
    }
    await sql(`delete from "visibility_role_mappings" where "admin_role_id" = ?`, [role.roleId]);
    await sql(`delete from "catalog_bulk_operations" where "requested_by_admin_user_id" = ?`, [role.adminUserId]);
    for (const name of Object.keys(surfaces)) {
      const r = results[`http_${name}_restricted_p95_ms`]!;
      const u = results[`http_${name}_unrestricted_p95_ms`]!;
      expect.soft(r, name).toBeLessThanOrEqual(u + 50);
      expect.soft(r, name).toBeLessThanOrEqual(300);
    }
  }, 30 * 60_000);

  /** A rule on a new, empty channel, previewed and confirmed — what the two attach cases share. */
  const confirmedAttach = async (channel: string): Promise<{ previewId: string; joins: number; live: number; previewMs: number; confirmedAt: number }> => {
    const rule = await call(h, 'POST', '/product-rules', {
      payload: { name: `bench ${Date.now()}`, definition: { match: 'all', conditions: [{ kind: 'catalogue_price', currencyCode: 'PLN', threshold: 'gt_zero' }] } },
    });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    const preview = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'attach', productRuleId: rule.body.data.id, salesChannelIds: [channel] } });
    expect(preview.status, JSON.stringify(preview.body)).toBeLessThan(300);
    const previewId = preview.body.data.previewId as string;
    const [live] = await sql<{ n: number }>(`select count(*)::int as n from "products" where "deleted_at" is null`);
    const started = performance.now();
    await websiteRules(h).runPreview(previewId);
    const previewMs = performance.now() - started;
    const [joins] = await sql<{ n: number }>(`select count(*)::int as n from "website_rule_preview_changes" where "preview_id" = ? and "op" = 'join'`, [
      previewId,
    ]);
    // FR-061 is measured from the change: the operator's confirm.
    const confirmedAt = performance.now();
    const confirmed = await call(h, 'POST', `/website-rules/previews/${previewId}/confirm`, { cookies: ADMIN });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(202);
    return { previewId, joins: joins!.n, live: live!.n, previewMs, confirmedAt };
  };

  /**
   * The apply with the post-commit dispatch of `sales_channels.membership_changed` timed in total
   * (the bus awaits its subscribers one event at a time) and per subscriber.
   */
  const timedApply = async (previewId: string): Promise<{ applied: number; applyMs: number; dispatchMs: number; perSubscriber: Record<string, { ms: number; calls: number }> }> => {
    const bus = h.eventBus as unknown as { dispatch(name: string, payload: unknown): Promise<void> };
    const dispatch = bus.dispatch.bind(bus);
    let dispatchMs = 0;
    bus.dispatch = async (name, payload) => {
      const t = performance.now();
      try {
        return await dispatch(name, payload);
      } finally {
        if (name === 'sales_channels.membership_changed') dispatchMs += performance.now() - t;
      }
    };
    const perSubscriber: Record<string, { ms: number; calls: number }> = {};
    const restore = timeSubscribers(perSubscriber);
    const started = performance.now();
    const { applied } = await websiteRules(h)
      .applyPreview(previewId)
      .finally(() => {
        bus.dispatch = dispatch;
        restore();
      });
    return { applied, applyMs: performance.now() - started, dispatchMs, perSubscriber };
  };

  const recordDispatch = (prefix: string, perSubscriber: Record<string, { ms: number; calls: number }>): void => {
    for (const [name, { ms, calls }] of Object.entries(perSubscriber)) {
      results[`${prefix}_dispatch_${name}_ms`] = Math.round(ms);
      results[`${prefix}_dispatch_${name}_calls`] = calls;
      results[`${prefix}_dispatch_${name}_mean_ms`] = calls > 0 ? Number((ms / calls).toFixed(3)) : 0;
    }
    notes[`${prefix}_catalog_revalidation_enabled`] = (
      cradle()['catalogCategoryRevalidator'] as { enabled: boolean }
    ).enabled;
  };

  /**
   * A rule attach on a channel that starts empty: the preview evaluates every product, the apply
   * admits the members one governor-token write each (with the admission's channel-status read,
   * R-11). Evaluated and admitted products per second are reported apart: only the second
   * carries the per-product writes. Spec 202 R-22 (T114): `search` is on its queued path, so the
   * apply's dispatch marks each product in Redis instead of waiting for Meilisearch; every
   * admitted product is left pending (proof the queued path ran), and the apply is asserted
   * under FR-061's 5 minutes.
   */
  it('website rule attach: evaluation and admission throughput (T098, T114)', async () => {
    await clearIndexSyncKeys();
    const channel = await createChannel(h, 'pvr-bench');
    const { previewId, joins, live, previewMs } = await confirmedAttach(channel);
    const { applied, applyMs, dispatchMs, perSubscriber } = await timedApply(previewId);
    const pendingAfterApply = await pendingCount();
    Object.assign(results, {
      rule_products_evaluated: live,
      rule_preview_ms: Math.round(previewMs),
      rule_evaluated_per_s: Math.round(live / (previewMs / 1000)),
      rule_admitted: applied,
      rule_apply_ms: Math.round(applyMs),
      rule_admitted_per_s: Math.round(applied / (applyMs / 1000)),
      rule_apply_event_dispatch_ms: Math.round(dispatchMs),
      rule_pending_after_apply: pendingAfterApply,
    });
    recordDispatch('rule', perSubscriber);
    expect(notes['rule_catalog_revalidation_enabled'], 'catalog revalidation timed on its production path').toBe(true);
    expect(applied).toBe(joins);
    expect(applied).toBeGreaterThan(1000);
    // Every admitted product marked, none indexed on the dispatch path: the queued path ran.
    expect(pendingAfterApply).toBe(applied);
    expect(perSubscriber['search']!.calls).toBe(applied);
    expect(results['rule_apply_ms']).toBeLessThan(300_000);
    expect(results['rule_dispatch_search_mean_ms'], 'search marks; it does not wait for the index').toBeLessThan(SEARCH_DISPATCH_MEAN_BOUND_MS);
    await clearWebsiteRules(h);
    await clearIndexSyncKeys();
  }, 60 * 60_000);

  /**
   * Spec 202 R-22 (T114) — FR-061 / SC-005 end to end with a live Meilisearch: the rule confirm,
   * the apply (memberships committed, products marked), then the index catch-up — the drain's
   * passes until the pending set is empty, every task succeeded. Four channels, so every batch
   * reconciles four indexes (R-22 item 4). Asserted: confirm → set empty ≤ 300 s; the commit and
   * catch-up split is recorded against R-22's 60 s / 4 min targets.
   */
  it.runIf(liveMeili)('website rule attach with a live search index: confirm → index caught up ≤ 300 s (FR-061, T114)', async () => {
    const client = new Meilisearch({ host: meilisearchHost, apiKey: meilisearchKey });
    await client.health();
    // Run on its own (`-t`), the rebuild case has not built the PLN flags the rule reads.
    if (results['rebuild_PLN_ms'] === undefined) {
      await flagsOf(h).requestRebuild(['PLN']);
      expect(await flagsOf(h).rebuildCurrency('PLN')).toBe(true);
    }
    for (let n = (await emFactory().count(SalesChannel, {})) + 1; n < LIVE_CHANNELS; n += 1) await createChannel(h, 'pvr-bench-extra');
    const governed = await createChannel(h, 'pvr-bench-live');
    const channels = await emFactory().find(SalesChannel, {});
    // `PERF_MEILI_MEMBERS=all`: every bench product is also on every other channel, so a batch
    // re-pushes each product's document to every index it belongs to (R-22 item 4, up to 4× the
    // documents) instead of deleting ids the other indexes never held. The default measures the
    // rule's own channel only.
    const allMembers = process.env['PERF_MEILI_MEMBERS'] === 'all';
    notes['live_members'] = allMembers ? 'all channels' : 'governed channel only';
    if (allMembers) {
      for (const channel of channels) {
        if (channel.id === governed) continue;
        await sql(
          `insert into "sales_channel_products" ("sales_channel_id", "product_id") select ?, p from unnest(?::uuid[]) as t(p) on conflict do nothing`,
          [channel.id, `{${productIds.join(',')}}`],
        );
      }
    }
    // Every channel index exists with its settings before the clock starts: a first write into a
    // missing index would also pay its creation and default settings.
    for (const channel of channels) await h.search.indexer.reindexChannel(emFactory(), channel);
    await clearIndexSyncKeys();
    const indexStartedAt = new Date().toISOString();

    const { previewId, joins, confirmedAt } = await confirmedAttach(governed);
    const { applied, perSubscriber } = await timedApply(previewId);
    const committedAt = performance.now();
    const pendingAfterApply = await pendingCount();
    expect(applied).toBe(joins);
    expect(applied).toBeGreaterThan(1000);
    expect(pendingAfterApply).toBe(applied);

    const lines: Array<{ level: string; obj: Record<string, unknown>; msg: string }> = [];
    const log: PlatformLogger = {
      info: (obj, msg) => void lines.push({ level: 'info', obj: obj as Record<string, unknown>, msg }),
      warn: (obj, msg) => void lines.push({ level: 'warn', obj: obj as Record<string, unknown>, msg }),
      error: (obj, msg) => void lines.push({ level: 'error', obj: obj as Record<string, unknown>, msg }),
    };
    const announced: SearchIndexProductsSyncedEvent[] = [];
    const passes: SearchIndexSyncPassResult[] = [];
    const revalidation = cradle()['catalogProductPageRevalidation'] as { idle(): Promise<void> };
    // The apply's own page revalidation settles first, so what follows is the catch-up's.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await revalidation.idle();
    const revalidatedBeforeCatchUp = revalidated.length;
    for (;;) {
      const { pending, inflight } = await store!.backlog();
      if (pending + inflight === 0) break;
      const pass = await runSearchIndexSyncPass({
        store: store!,
        sync: (ids, guard) => h.search.indexer.syncProducts(emFactory(), ids, undefined, guard),
        emit: (event) => {
          announced.push(event);
          h.eventBus.emit(SEARCH_INDEX_PRODUCTS_SYNCED_EVENT, event);
        },
        log,
      });
      passes.push(pass);
      // An engine fault waits out a back-off in production; here it is a failed measurement.
      expect(pass.status, JSON.stringify(lines.filter((l) => l.level !== 'info'))).toBe('ran');
    }
    const caughtUpAt = performance.now();
    // `catalog` takes the announcement (R-21 as amended): the debounce, then the governed read.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await revalidation.idle();
    const listingsDroppedAfterCatchUp = revalidated.slice(revalidatedBeforeCatchUp).some((tags) => tags.includes('catalog:products'));

    // What Meilisearch did meanwhile, per index: documents received, ids deleted, failed tasks.
    const perIndex: Record<string, { written: number; deleted: number; tasks: number }> = {};
    let failedTasks = 0;
    for (let from: number | null | undefined = undefined; ; ) {
      const page = await client.tasks.getTasks({ afterEnqueuedAt: indexStartedAt, limit: 1000, ...(from != null ? { from } : {}) });
      for (const task of page.results) {
        if (task.type !== 'documentAdditionOrUpdate' && task.type !== 'documentDeletion') continue;
        const entry = (perIndex[task.indexUid ?? '?'] ??= { written: 0, deleted: 0, tasks: 0 });
        entry.tasks += 1;
        if (task.status === 'failed') failedTasks += 1;
        if (task.type === 'documentAdditionOrUpdate') entry.written += task.details?.receivedDocuments ?? 0;
        else entry.deleted += task.details?.providedIds ?? 0;
      }
      if (page.next == null) break;
      from = page.next;
    }
    const governedChannel = channels.find((c) => c.id === governed)!;
    const governedDocuments = (await client.index(indexUidFor(governedChannel)).getStats()).numberOfDocuments;
    const catchUpMs = caughtUpAt - committedAt;
    const drained = passes.reduce((sum, p) => sum + p.drained, 0);
    Object.assign(results, {
      live_channels: channels.length,
      live_admitted: applied,
      live_commit_ms: Math.round(committedAt - confirmedAt),
      index_catch_up_ms: Math.round(catchUpMs),
      index_products_per_s: Math.round(drained / (catchUpMs / 1000)),
      live_confirm_to_index_ms: Math.round(caughtUpAt - confirmedAt),
      live_passes: passes.length,
      live_batches: passes.reduce((sum, p) => sum + p.batches, 0),
      live_drained: drained,
      live_poisoned: passes.reduce((sum, p) => sum + p.poisoned, 0),
      live_failed_tasks: failedTasks,
      live_error_lines: lines.filter((l) => l.level === 'error').length,
      live_lag_warn_lines: lines.filter((l) => l.level === 'warn').length,
      live_announcements: announced.length,
      live_governed_documents: governedDocuments,
    });
    notes['live_per_index'] = perIndex;
    recordDispatch('live', perSubscriber);
    expect(results['live_poisoned']).toBe(0);
    expect(failedTasks).toBe(0);
    expect(results['live_error_lines'], JSON.stringify(lines.filter((l) => l.level === 'error'))).toBe(0);
    expect(drained).toBe(applied);
    expect(governedDocuments).toBe(applied);
    // The announcement names the governed channel once the set is empty (R-22 item 8).
    expect(announced.at(-1)?.channelIds).toContain(governed);
    // … and `catalog` dropped the governed channel's listing and search reads after it.
    expect(listingsDroppedAfterCatchUp, JSON.stringify(revalidated.slice(revalidatedBeforeCatchUp))).toBe(true);
    // FR-061 / SC-005 end to end: rule confirm → search index current.
    expect(results['live_confirm_to_index_ms']).toBeLessThanOrEqual(300_000);
    await clearWebsiteRules(h);
    await clearIndexSyncKeys();
  }, 60 * 60_000);

  it('SC-008 — during a designation rebuild nothing qualifies only through the rebuilding currency', async () => {
    const book = await ensureBaseBookSql(h.em(), 'USD');
    const [channel] = await sql<{ id: string }>(`select "id" from "sales_channels" limit 1`);
    // A designation the served USD flags were not built for: until the swap, USD meets nothing.
    await sql(
      `insert into "catalogue_price_designations" ("currency_code", "price_list_id", "sales_channel_id", "updated_at") values ('USD', ?, ?, now())`,
      [book, channel!.id],
    );
    const category = await sql<{ id: string }>(
      `insert into "visibility_categories" ("id", "name", "version", "created_at", "updated_at") values (gen_random_uuid(), 'USD only', 1, now(), now()) returning "id"`,
    );
    await sql(
      `insert into "visibility_category_conditions" ("id", "visibility_category_id", "currency_code", "threshold") values (gen_random_uuid(), ?, 'USD', 'gte_zero')`,
      [category[0]!.id],
    );
    const role = await roleWith(h, ['rfqs:handle']);
    await sql(`insert into "visibility_role_mappings" ("admin_role_id", "target", "visibility_category_id", "updated_at") values (?, 'category', ?, now())`, [
      role.roleId,
      category[0]!.id,
    ]);
    const scope = await scopePort(h).resolveScope(role.adminUserId);
    expect(scopePort(h).productPredicate(scope, { productId: '"p"."id"' })).toEqual({ kind: 'deny' });
  });
});
