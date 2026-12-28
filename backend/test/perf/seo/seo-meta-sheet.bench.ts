// perf-weight: heavy — not yet measured on the CI runner; 79 s on a dev box, 46 s of it the test (2026-12-23).
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEO_META_SHEET_COLUMNS, SEO_META_SHEET_ROWS_MAX, serializeCsv } from '@endora-commerce/contracts';
import { SeoMetaSheetFixture } from '../../helpers/seo-meta-sheet-fixture.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/216-seo-metadata-import-export/` T101 (SC-003) — the largest SEO metadata sheet: 50 000 rows,
 * 20 000 categories and 5 000 CMS pages in two languages, every row with a title, a description and a
 * robots directive, and every fourth with a canonical page. Over the whole HTTP layer, each within
 * 60 s: the check, the apply that creates every override, an apply that updates every one, and its
 * undo. Prints the peak heap of each and the size of `seo_meta_import_items`.
 *
 * Tuning knobs (env):
 *   PERF_SEO_SHEET_ROWS — rows of the file (default 50 000)
 *   PERF_SEO_SHEET_MS   — the budget of each step (default 60 000)
 *   PERF_RUN            — set to 'true' to run at all
 *   STOREFRONT_BASE_URL, REVALIDATE_SECRET — a running storefront; then the times include its revalidation
 */

const rowCount = Number(process.env['PERF_SEO_SHEET_ROWS'] ?? SEO_META_SHEET_ROWS_MAX);
const budgetMs = Number(process.env['PERF_SEO_SHEET_MS'] ?? '60000');
const LANGUAGES = ['pl-PL', 'en-US'] as const;
const ADMIN = { b2b_session: 'stub-admin-session' };
const MB = 1024 * 1024;

describe.skipIf(process.env['PERF_RUN'] !== 'true')('seo — the largest metadata sheet (216 T101)', () => {
  let h: BackendServerHandle;
  let f: SeoMetaSheetFixture;
  let pages: Array<{ type: string; id: string }> = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new SeoMetaSheetFixture(h);
    await f.reset();
    const pageCount = Math.ceil(rowCount / LANGUAGES.length);
    const categories = await f.categories(Math.ceil((pageCount * 4) / 5));
    const cms = (await f.sql<{ id: string }>(
      `insert into cms_pages (id, title, slug, path, created_at, updated_at)
       select gen_random_uuid(), '{"en-US":"Bench"}'::jsonb, 'bench-${f.run}-' || g, 'bench-${f.run}-' || g, now(), now()
         from generate_series(1, ?::int) g returning id::text`,
      [pageCount - categories.length],
    )).map((row) => row.id);
    pages = [...categories.map((id) => ({ type: 'category', id })), ...cms.map((id) => ({ type: 'cms_page', id }))];
  }, 300_000);

  afterAll(async () => {
    if (!h) return;
    await f.sql(`delete from cms_pages where slug like ?`, [`bench-${f.run}-%`]);
    await f.cleanup();
    await teardownBackendServer(h);
  }, 300_000);

  const file = (title: string, robots: string): string =>
    serializeCsv([
      [...SEO_META_SHEET_COLUMNS],
      ...Array.from({ length: rowCount }, (_, i) => {
        const page = pages[Math.floor(i / LANGUAGES.length)]!;
        const cells: Record<string, string> = {
          entity_type: page.type,
          id: page.id,
          language: LANGUAGES[i % LANGUAGES.length]!,
          title: `${title} ${i}`,
          description: `A description of page ${i} of the shop, about as long as they are.`,
          robots,
          // A page of the file's other half, so that the check has pages to look up.
          canonical: i % 4 === 0 ? `category:${pages[(Math.floor(i / LANGUAGES.length) + 7) % Math.ceil(pages.length / 2)]!.id}` : '',
        };
        return SEO_META_SHEET_COLUMNS.map((column) => cells[column] ?? '');
      }),
    ]);

  async function step(name: string, url: string, payload?: string): Promise<Record<string, unknown>> {
    let peak = 0;
    const base = process.memoryUsage().heapUsed;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 50);
    const started = performance.now();
    const res = await h.app.inject({
      method: 'POST',
      url,
      cookies: ADMIN,
      ...(payload === undefined ? {} : { headers: { 'content-type': 'text/csv' }, payload }),
    });
    const ms = performance.now() - started;
    clearInterval(sample);
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    console.warn(
      `[216 T101] ${name}: ${(ms / 1000).toFixed(1)} s, heap at most +${((peak - base) / MB).toFixed(0)} MB${payload === undefined ? '' : `, file ${(Buffer.byteLength(payload) / MB).toFixed(1)} MiB`}`,
    );
    expect(ms, name).toBeLessThan(budgetMs);
    return (res.json() as { data: Record<string, unknown> }).data;
  }

  it(
    `checks, applies and undoes ${rowCount} rows, each within ${budgetMs} ms`,
    async () => {
      const outcomes = (outcome: string) => ({ created: 0, updated: 0, removed: 0, unchanged: 0, refused: 0, [outcome]: rowCount });
      const [first, second] = [file('Title', 'INDEX, FOLLOW'), file('New title', 'NOINDEX, FOLLOW')];
      const url = '/api/v1/admin/import/seo-meta';

      expect(await step('check', `${url}?dryRun=true`, first)).toMatchObject({ outcomes: outcomes('created'), importId: null });
      expect(await step('apply, every override created', url, first)).toMatchObject({ outcomes: outcomes('created') });
      const { importId, outcomes: updated } = (await step('apply, every override updated', url, second)) as { importId: string; outcomes: unknown };
      expect(updated).toEqual(outcomes('updated'));

      const [size] = await f.sql<{ total: string; state: string }>(
        `select pg_total_relation_size('seo_meta_import_items')::text as total,
                (select avg(pg_column_size("after"))::int::text from seo_meta_import_items where import_id = ?) as state`,
        [importId],
      );
      console.warn(`[216 T101] seo_meta_import_items after the two applies: ${(Number(size!.total) / MB).toFixed(0)} MB, ${size!.state} bytes per stored state`);

      expect(await step('undo', `/api/v1/admin/seo/meta-imports/${importId}/revert`)).toMatchObject({ reverted: rowCount, conflictCount: 0 });
      expect(await f.sql(`select count(*)::int as n from seo_meta_overrides where title like 'Title %'`)).toEqual([{ n: rowCount }]);
    },
    budgetMs * 5,
  );
});
