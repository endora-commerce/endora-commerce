// perf-weight: fast — not yet measured on the CI runner; 77 s on a loaded dev box, 9 s of it the bench: at p95 a category page adds 3.2 ms, a filter state 3.6 ms, a landing page 12.2 ms (2026-12-23).
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StorefrontCategoryLandingIndex, StorefrontLandingResolution } from '@endora-commerce/contracts';
import { landingFilterSignature, requestLandingSignature } from '@endora-commerce/contracts/filter-landing-page-signature';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` T049 (SC-003) — what landing pages add to a category or landing
 * page render on a category with 500 of them: at most 20 ms at p95.
 *
 * The bench times the added work itself, not two whole renders: a render's own p95 (products,
 * facets, prices) moves by more than the budget between runs. A category page adds the index read
 * and the matching of its links; a filter state adds the index read and one match before the
 * redirect; a landing page adds the resolve and then the index. They are timed in sequence, over
 * the whole HTTP layer, answer parsed. That is an upper bound: the storefront reads the index beside
 * its product reads, and keeps both answers in its Data Cache for 300 s.
 *
 * The process's landing index is warm, as SC-003 states ("cached lookups"); the first, cold read is
 * printed beside it and is not budgeted.
 *
 * Tuning knobs (env):
 *   PERF_LANDING_PAGES      — landing pages on the category (default 500)
 *   PERF_LANDING_ITERATIONS — timed renders of each kind (default 300)
 *   PERF_LANDING_P95_MS     — the budget (default 20)
 *   PERF_RUN                — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const pageCount = Number(process.env['PERF_LANDING_PAGES'] ?? '500');
const iterations = Number(process.env['PERF_LANDING_ITERATIONS'] ?? '300');
const budgetMs = Number(process.env['PERF_LANDING_P95_MS'] ?? '20');

const ADMIN = { b2b_session: 'stub-admin-session' };
const STOREFRONT = '/api/v1/storefront/filter-landing-pages';

function p95(samples: number[]): number {
  return [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]!;
}

describe.skipIf(!shouldRun)('filter_landing_pages — what a category render pays for them (218 T049)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `flpb-${tag}` };
  const attribute = `flpb_brand_${tag}`;
  let categoryId: string;
  const sql = (text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params);

  async function read<T>(path: string): Promise<T> {
    const res = await h.app.inject({ method: 'GET', url: `${STOREFRONT}${path}`, headers: { 'x-sales-channel': channel.code } });
    if (res.statusCode !== 200) throw new Error(`${path}: ${res.statusCode} ${res.body}`);
    return (JSON.parse(res.body) as { data: T }).data;
  }
  const index = () => read<StorefrontCategoryLandingIndex>(`/categories/${categoryId}?channel=${channel.code}&language=pl-PL`);
  const resolve = (n: number) =>
    read<StorefrontLandingResolution>(`/resolve?categoryId=${categoryId}&slug=marka-${n}&channel=${channel.code}&language=pl-PL`);

  /** The storefront's match (`landingHrefOf`): a map of the index, asked for `asked` states. */
  function match(answer: StorefrontCategoryLandingIndex, asked: number): (string | undefined)[] {
    const paths = new Map(answer.landingPages.map((page) => [page.signature, page.path]));
    return Array.from({ length: asked }, (_, i) => {
      const signature = requestLandingSignature({ attributeFilters: { [attribute]: [`v${i + 1}`] }, hasPriceBound: false });
      return signature === null ? undefined : paths.get(signature);
    });
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"218 bench"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    const options = Array.from({ length: pageCount }, (_, i) => ({ value: `v${i + 1}`, labelDefault: `Value ${i + 1}`, isDefault: false }));
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: { key: attribute, label: { 'en-US': attribute }, labelDefault: attribute, type: 'select', isSearchable: false, isFilterable: true, isVariantAxis: false, options },
    });
    expect(created.statusCode, created.body).toBe(201);
    const category = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      cookies: ADMIN,
      payload: { name: { 'pl-PL': 'Pomiar', 'en-US': 'Bench' }, slug: `flpb-${tag}` },
    });
    expect(category.statusCode, category.body).toBe(201);
    categoryId = (category.json() as { data: { id: string } }).data.id;

    // With SQL: the bench measures the reads, and 500 landing Commands would measure the Command Bus.
    const pages = Array.from({ length: pageCount }, (_, i) => {
      const filters = [{ attributeKey: attribute, values: [`v${i + 1}`] }];
      return { id: randomUUID(), n: i + 1, filters, signature: landingFilterSignature(filters) };
    });
    await sql(
      `insert into "filter_landing_pages" ("id", "sales_channel_id", "category_id", "code", "filters", "filter_signature", "is_active", "position", "version", "created_at", "updated_at")
       select (p->>'id')::uuid, ?, ?, 'flpb-' || (p->>'n'), p->'filters', p->>'signature', true, (p->>'n')::int, 1, now(), now()
       from jsonb_array_elements(?::jsonb) p`,
      [channel.id, categoryId, JSON.stringify(pages)],
    );
    await sql(
      `insert into "filter_landing_page_languages" ("id", "filter_landing_page_id", "sales_channel_id", "category_id", "language_code", "slug", "title", "meta_description", "heading", "content_changed_at", "created_at", "updated_at")
       select gen_random_uuid(), (p->>'id')::uuid, ?, ?, l.code, l.slug || (p->>'n'), 'Bench ' || (p->>'n'), 'A bench page', 'Bench ' || (p->>'n'), now(), now(), now()
       from jsonb_array_elements(?::jsonb) p, (values ('pl-PL', 'marka-'), ('en-US', 'brand-')) l(code, slug)`,
      [channel.id, categoryId, JSON.stringify(pages)],
    );
  }, 120_000);

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from "filter_landing_pages" where "sales_channel_id" = ?`, [channel.id]);
    if (categoryId) await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/categories/${categoryId}`, cookies: ADMIN });
    await sql(`delete from "sales_channels" where "id" = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it(
    `adds at most ${budgetMs} ms at p95 with ${pageCount} landing pages`,
    async () => {
      const coldStart = performance.now();
      const first = await index();
      const cold = performance.now() - coldStart;
      // An index that served nothing would be the fastest one: count before timing.
      expect(first.landingPages).toHaveLength(pageCount);
      expect(match(first, 1)).toEqual([first.landingPages[0]!.path]);
      expect((await resolve(1)).kind).toBe('landing');

      const timings: Record<'category' | 'filterState' | 'landing', number[]> = { category: [], filterState: [], landing: [] };
      const timed = async (kind: keyof typeof timings, work: () => Promise<unknown>) => {
        const started = performance.now();
        await work();
        timings[kind].push(performance.now() - started);
      };
      for (let i = -20; i < iterations; i++) {
        if (i === 0) for (const kind of Object.values(timings)) kind.length = 0; // warm-up
        await timed('category', async () => match(await index(), 24));
        await timed('filterState', async () => match(await index(), 1));
        await timed('landing', async () => {
          await resolve((Math.abs(i) % pageCount) + 1);
          match(await index(), 24);
        });
      }
      const measured = Object.fromEntries(Object.entries(timings).map(([kind, samples]) => [kind, p95(samples)]));
      console.warn(
        `[218 T049] added at p95 with ${pageCount} landing pages: ` +
          Object.entries(measured)
            .map(([kind, ms]) => `${kind} ${ms.toFixed(1)} ms`)
            .join(', ') +
          `; first (cold) index read ${cold.toFixed(1)} ms, ${(JSON.stringify(first).length / 1024).toFixed(0)} KiB`,
      );
      for (const [kind, ms] of Object.entries(measured)) expect(ms, kind).toBeLessThanOrEqual(budgetMs);
    },
    180_000,
  );
});
