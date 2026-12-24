// perf-weight: heavy — not yet measured on the CI runner; 17 min on a dev box (2026-12-23).
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serializeCsv } from '@endora-commerce/contracts';
import { createImportProfile } from '../../helpers/import-profile.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/216-seo-metadata-import-export/` T102 (SC-001) — a products file of 10 000 products with a
 * title, a description and a robots directive in two languages, over the whole HTTP layer: the check,
 * the apply that creates every override, an apply that updates every one and the same file once more,
 * each within a guard of 10 minutes (SC-001 compares with `master` before the feature; the spec has the
 * numbers); then the export of 50 000 products with and without the SEO columns, for its
 * time and memory. Every product changed is announced on its own (`product.updated.v1`), as the file
 * always did, so the applies include the subscribers.
 *
 * Tuning knobs (env):
 *   PERF_PRODUCTS_SEO_ROWS    — products in the file (default 10 000)
 *   PERF_PRODUCTS_SEO_CATALOG — products in the catalogue (default 50 000)
 *   PERF_PRODUCTS_SEO_MS      — the budget of each import step (default 600 000)
 *   PERF_RUN                  — set to 'true' to run at all
 *   STOREFRONT_BASE_URL, REVALIDATE_SECRET — a running storefront; then the times include its revalidation
 */

const rowCount = Number(process.env['PERF_PRODUCTS_SEO_ROWS'] ?? '10000');
const catalogSize = Number(process.env['PERF_PRODUCTS_SEO_CATALOG'] ?? '50000');
const budgetMs = Number(process.env['PERF_PRODUCTS_SEO_MS'] ?? '600000');
const LANGUAGES = ['pl-PL', 'en-US'] as const;
const ADMIN = { b2b_session: 'stub-admin-session' };
const MB = 1024 * 1024;

describe.skipIf(process.env['PERF_RUN'] !== 'true')('import_export — a products file with SEO columns (216 T102)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let profile: string;
  let code: string;
  let announced = 0;
  const sku = (n: number | string) => `PSB-${fx.run}-${n}`;
  const mine = `select id from products where sku like ?`;

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    const channel = await fx.channel(LANGUAGES);
    code = (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [channel]))[0]!.code;
    await fx.sql(
      `insert into products (id, sku, slug, type, status, visibility, name, description, attribute_values, created_at, updated_at)
       select gen_random_uuid(), 'PSB-${fx.run}-' || g, 'psb-${fx.run}-' || g, 'simple', 'active', 'public', 'Bench product ' || g, '', '{}'::jsonb, now(), now()
         from generate_series(0, ?::int - 1) g`,
      [catalogSize],
    );
    await fx.sql(`insert into sales_channel_products (sales_channel_id, product_id) select ?, id from products where sku like ?`, [channel, sku('%')]);
    await fx.sql('analyze products, sales_channel_products');
    profile = await createImportProfile(h, { allowSeoColumns: true });
    h.eventBus.on('product.updated.v1' as never, () => void announced++);
  }, 300_000);

  afterAll(async () => {
    if (!h) return;
    const like = [sku('%')];
    await fx.sql(`delete from seo_meta_overrides where entity_type = 'product' and entity_id in (${mine})`, like);
    await fx.sql(`delete from sales_channel_products where product_id in (${mine})`, like);
    await fx.sql(`delete from products where sku like ?`, like);
    if (profile) await fx.sql(`delete from import_profiles where id = ?`, [profile]);
    await fx.cleanup();
    await teardownBackendServer(h);
  }, 300_000);

  const file = (title: string, robots: string): string =>
    serializeCsv([
      ['sku', ...LANGUAGES.flatMap((language) => ['title', 'description', 'robots'].map((field) => `seo:${field}@${code}/${language}`))],
      ...Array.from({ length: rowCount }, (_, i) => [
        sku(i),
        ...LANGUAGES.flatMap((language) => [
          `${title} ${i} ${language}`.padEnd(55, '.'),
          `A description of product ${i} in ${language}, about as long as they are. `.padEnd(155, '.'),
          robots,
        ]),
      ]),
    ]);

  async function measured<T extends { statusCode: number; body: string }>(name: string, run: () => Promise<T>): Promise<{ res: T; ms: number }> {
    let peak = 0;
    const base = process.memoryUsage().heapUsed;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 50);
    const started = performance.now();
    const events = announced;
    const res = await run();
    const ms = performance.now() - started;
    clearInterval(sample);
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    console.warn(`[216 T102] ${name}: ${(ms / 1000).toFixed(1)} s, heap at most +${((peak - base) / MB).toFixed(0)} MB, ${announced - events} products announced`);
    return { res, ms };
  }

  async function imported(name: string, payload: string, dryRun = false): Promise<Record<string, unknown>> {
    const { res, ms } = await measured(`${name} (${(Buffer.byteLength(payload) / MB).toFixed(1)} MiB)`, () =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/import/products?profileId=${profile}${dryRun ? '&dryRun=true' : ''}`,
        cookies: ADMIN,
        headers: { 'content-type': 'text/csv' },
        payload,
      }),
    );
    expect(ms, name).toBeLessThan(budgetMs);
    const report = (res.json() as { data: { errors: unknown[]; fieldErrors?: unknown[] } }).data;
    expect([report.errors, report.fieldErrors ?? []]).toEqual([[], []]);
    return report;
  }
  const holding = async (title: string) =>
    (
      await fx.sql<{ n: number }>(
        `select count(*)::int as n from seo_meta_overrides where entity_type = 'product' and title like ? and robots is not null and entity_id in (${mine})`,
        [`${title} %`, sku('%')],
      )
    )[0]!.n;

  it(
    `checks and applies ${rowCount} products in ${LANGUAGES.length} languages, each step within ${budgetMs} ms`,
    async () => {
      const [first, second] = [file('Title', 'INDEX, FOLLOW'), file('New title', 'NOINDEX, FOLLOW')];
      await imported('check', first, true);
      expect(await holding('Title')).toBe(0);
      await imported('apply, every override created', first);
      expect(await holding('Title')).toBe(rowCount * LANGUAGES.length);
      await imported('apply, every override updated', second);
      expect(await holding('New title')).toBe(rowCount * LANGUAGES.length);
      const before = announced;
      await imported('apply, nothing to change', second);
      expect(announced).toBe(before);
    },
    budgetMs * 5,
  );

  it(
    `exports ${catalogSize} products with and without the SEO columns`,
    async () => {
      // The products the file did not name get the same two overrides, so that every row of the export holds some.
      for (const language of LANGUAGES) {
        await fx.sql(
          `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, locale, title, description, robots, created_at, updated_at)
           select gen_random_uuid(), 'product', p.id, m.sales_channel_id, ?, rpad('Title ', 55, '.'), rpad('Description ', 155, '.'), 'INDEX, FOLLOW', now(), now()
             from products p join sales_channel_products m on m.product_id = p.id
            where p.sku like ?
              and not exists (select 1 from seo_meta_overrides o where o.entity_type = 'product' and o.entity_id = p.id and o.locale = ?)`,
          [language, sku('%'), language],
        );
      }
      for (const columns of ['catalog', 'seo', 'all']) {
        const { res } = await measured(`export, columns=${columns}`, () =>
          h.app.inject({ method: 'GET', url: `/api/v1/admin/export/products.csv?columns=${columns}`, cookies: ADMIN }),
        );
        expect(res.body.split(sku('')).length).toBeGreaterThan(catalogSize);
        console.warn(`[216 T102]   ${(Buffer.byteLength(res.body) / MB).toFixed(1)} MiB`);
      }
    },
    budgetMs * 3,
  );
});
