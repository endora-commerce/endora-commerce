// perf-weight: fast — not yet measured on the CI runner; 18 s on a dev box at the default corpus and iterations (2026-12-18).
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UrlAddressSource } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T040b — the p99 of each registered address source's `visibleAddress`,
 * the one owner call the lazy resolve makes per answer (`contracts/storefront-map.md` §7.2). The
 * resolve's response floor is `max(50 ms, measured p99)` (`URL_REDIRECT_RESOLVE_FLOOR_MS` in
 * `packages/modules/url_redirects/src/backend/services/resolve.service.ts`); re-run this and
 * re-record the floor when a source changes.
 *
 * ## The corpus
 *
 * One channel carrying `PERF_VISIBLE_CORPUS` entities of each type — half of the products
 * restricted to one Organization — and a visitor of that Organization. Each call asks for a random
 * entity of the corpus, so the reads are not one row kept warm.
 *
 * Tuning knobs (env):
 *   PERF_VISIBLE_CORPUS      — entities per type (default 2000)
 *   PERF_VISIBLE_ITERATIONS  — calls per source after warm-up (default 500)
 *   PERF_VISIBLE_P99_MS      — the budget per source (default 50, the floor's lower bound)
 *   PERF_RUN                 — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const corpusSize = Number(process.env['PERF_VISIBLE_CORPUS'] ?? '2000');
const iterations = Number(process.env['PERF_VISIBLE_ITERATIONS'] ?? '500');
const p99BudgetMs = Number(process.env['PERF_VISIBLE_P99_MS'] ?? '50');
const WARM_UP = 50;

function percentile(samples: readonly number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

describe.skipIf(!shouldRun)('url_redirects visibleAddress — p99 per source (213 T040b)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channelId = randomUUID();
  const organizationId = randomUUID();
  const ids: Record<string, string[]> = { product: [], cms_page: [], blog_post: [], blog_category: [] };
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 bench"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, `urp-${tag}`],
    );
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
       select gen_random_uuid(), 'URP-' || ? || '-' || g, 'urp-' || ? || '-' || g, 'simple', 'active', 'Bench product', null,
              case when g % 2 = 0 then 'organization_restricted' else 'public' end,
              case when g % 2 = 0 then jsonb_build_array(?::text) else '[]'::jsonb end, now(), now()
       from generate_series(1, ?) g`,
      [tag, tag, organizationId, corpusSize],
    );
    await sql(
      `insert into sales_channel_products (sales_channel_id, product_id)
       select ?, id from products where sku like ?`,
      [channelId, `URP-${tag}-%`],
    );
    ids['product'] = ((await sql(`select id::text as id from products where sku like ?`, [`URP-${tag}-%`])) as Array<{ id: string }>).map((r) => r.id);

    const content = JSON.stringify({ languages: { 'en-US': { root: { props: {} }, content: [] } } });
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords, content, languages, version)
       select gen_random_uuid(), 'urp-' || ? || '-' || g, 'published', '{"en-US":"t"}'::jsonb, '{"en-US":""}'::jsonb, now(), null, now(), now(),
              'Bench page', 'urp-' || ? || '-' || g, true, null, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ?::jsonb, '["en-US"]'::jsonb, 1
       from generate_series(1, ?) g`,
      [tag, tag, content, corpusSize],
    );
    await sql(
      `insert into cms_page_sales_channels (page_id, sales_channel_id, slug)
       select id, ?, slug from cms_pages where path like ?`,
      [channelId, `urp-${tag}-%`],
    );
    ids['cms_page'] = ((await sql(`select id::text as id from cms_pages where path like ?`, [`urp-${tag}-%`])) as Array<{ id: string }>).map((r) => r.id);

    await sql(
      `insert into blog_posts (id, slug, name, content, status, active, version, created_at, updated_at)
       select gen_random_uuid(), 'urp-' || ? || '-' || g, '{"en-US":"p"}'::jsonb, '{}'::jsonb, 'published', true, 1, now(), now()
       from generate_series(1, ?) g`,
      [tag, corpusSize],
    );
    await sql(
      `insert into blog_post_sales_channels (blog_post_id, sales_channel_id, slug)
       select id, ?, slug from blog_posts where slug like ?`,
      [channelId, `urp-${tag}-%`],
    );
    await sql(
      `insert into blog_post_languages (blog_post_id, language)
       select id, 'en-US' from blog_posts where slug like ?`,
      [`urp-${tag}-%`],
    );
    ids['blog_post'] = ((await sql(`select id::text as id from blog_posts where slug like ?`, [`urp-${tag}-%`])) as Array<{ id: string }>).map((r) => r.id);

    await sql(
      `insert into blog_categories (id, slug, name, enabled, version, created_at, updated_at)
       select gen_random_uuid(), 'urp-' || ? || '-' || g, '{"en-US":"c"}'::jsonb, true, 1, now(), now()
       from generate_series(1, ?) g`,
      [tag, corpusSize],
    );
    await sql(
      `insert into blog_category_sales_channels (blog_category_id, sales_channel_id, slug)
       select id, ?, slug from blog_categories where slug like ?`,
      [channelId, `urp-${tag}-%`],
    );
    ids['blog_category'] = ((await sql(`select id::text as id from blog_categories where slug like ?`, [`urp-${tag}-%`])) as Array<{ id: string }>).map(
      (r) => r.id,
    );
    await sql('analyze');
  }, 300_000);

  afterAll(async () => {
    if (h) {
      await sql(`delete from blog_category_sales_channels where sales_channel_id = ?`, [channelId]);
      await sql(`delete from blog_categories where slug like ?`, [`urp-${tag}-%`]);
      await sql(`delete from blog_post_languages where blog_post_id in (select id from blog_posts where slug like ?)`, [`urp-${tag}-%`]);
      await sql(`delete from blog_post_sales_channels where sales_channel_id = ?`, [channelId]);
      await sql(`delete from blog_posts where slug like ?`, [`urp-${tag}-%`]);
      await sql(`delete from cms_page_sales_channels where sales_channel_id = ?`, [channelId]);
      await sql(`delete from cms_pages where path like ?`, [`urp-${tag}-%`]);
      await sql(`delete from sales_channel_products where sales_channel_id = ?`, [channelId]);
      await sql(`delete from products where sku like ?`, [`URP-${tag}-%`]);
      await sql(`delete from sales_channels where id = ?`, [channelId]);
      await teardownBackendServer(h);
    }
  });

  it.each(['product', 'cms_page', 'blog_post', 'blog_category'])(
    '%s answers visibleAddress within the floor at p99',
    async (entityType) => {
      const registry = h.container.resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry');
      const source = registry.lookup(entityType)?.source;
      expect(source, `no ${entityType} source registered`).toBeDefined();
      const pool = ids[entityType]!;
      expect(pool.length).toBe(corpusSize);
      const visitor = { salesChannelId: channelId, customerAccountId: randomUUID(), organizationId };
      const pick = () => pool[Math.floor(Math.random() * pool.length)]!;

      let answered = 0;
      for (let i = 0; i < WARM_UP; i++) await source!.visibleAddress(visitor, pick(), 'en-US');
      const samples: number[] = [];
      for (let i = 0; i < iterations; i++) {
        const started = performance.now();
        const address = await source!.visibleAddress(visitor, pick(), 'en-US');
        samples.push(performance.now() - started);
        if (address !== null) answered++;
      }
      // Every corpus entity is visible to this visitor: a null would be a seeding hole, not speed.
      expect(answered).toBe(iterations);
      const p50 = percentile(samples, 50);
      const p99 = percentile(samples, 99);
      console.warn(`[213 T040b] ${entityType}: p50 ${p50.toFixed(2)} ms, p99 ${p99.toFixed(2)} ms over ${iterations} calls, corpus ${corpusSize}`);
      expect(p99).toBeLessThanOrEqual(p99BudgetMs);
    },
    120_000,
  );
});
