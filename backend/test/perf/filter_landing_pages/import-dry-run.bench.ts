// perf-weight: fast — not yet measured on the CI runner; 75 s on a dev box, 33 s of it the dry run of 10 000 rows (2026-12-23).
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serializeCsv } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` T084 (SC-006) — the dry run of a file of 10 000 rows: under 60 s
 * over the whole HTTP layer, and every planted defect reported on its row with its own code. The
 * file is the costly kind: every row is a new version, so each listing is also asked whether it
 * shows any product. Every category has 1 000 products, on half of the values the file names; the
 * other half of the pages is empty.
 *
 * Tuning knobs (env):
 *   PERF_LANDING_IMPORT_ROWS — rows of the file (default 10 000)
 *   PERF_LANDING_IMPORT_MS   — the budget (default 60 000)
 *   PERF_RUN                 — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const rowCount = Number(process.env['PERF_LANDING_IMPORT_ROWS'] ?? '10000');
const budgetMs = Number(process.env['PERF_LANDING_IMPORT_MS'] ?? '60000');

const ADMIN = { b2b_session: 'stub-admin-session' };
const HEADER = ['channel', 'code', 'language', 'category', 'filters', 'slug', 'title', 'metaDescription', 'heading'] as const;
type Cells = Record<(typeof HEADER)[number], string>;
const VALUES = 500;
const EVERY = 250;
const PRODUCTS_PER_CATEGORY = 1_000;

describe.skipIf(!shouldRun)('filter_landing_pages — the dry run of a large file (218 T084)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `flpd-${tag}` };
  const attribute = `flpd_brand_${tag}`;
  const categoryIds: string[] = [];
  const sql = (text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params);

  async function post(url: string, payload: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"218 import bench"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    await post('/api/v1/admin/catalog/attributes', {
      key: attribute,
      label: { 'en-US': attribute },
      labelDefault: attribute,
      type: 'select',
      isSearchable: false,
      isFilterable: true,
      isVariantAxis: false,
      options: Array.from({ length: VALUES }, (_, i) => ({ value: `v${i}`, labelDefault: `Value ${i}`, isDefault: false })),
    });
    for (let i = 0; i * VALUES * 2 < rowCount; i++) {
      categoryIds.push(await post('/api/v1/admin/catalog/categories', { name: { 'en-US': `Bench ${i}` }, slug: `flpd-${tag}-${i}` }));
    }
    await sql(
      `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "visibility", "attribute_values", "created_at", "updated_at")
       select gen_random_uuid(), 'FLPD-' || ?::text || '-' || g, 'flpd-' || ?::text || '-' || g, 'simple', 'active', 'x', 'x', 'public',
              jsonb_build_object(?::text, 'v' || (g % ?::int)), now(), now()
         from generate_series(1, ?::int) g`,
      [tag, tag, attribute, VALUES / 2, categoryIds.length * PRODUCTS_PER_CATEGORY],
    );
    const products = `select "id", (row_number() over (order by "sku"))::int as n from "products" where "sku" like ?`;
    await sql(`insert into "product_categories" ("product_id", "category_id") select p.id, (?::uuid[])[1 + (p.n % ?::int)] from (${products}) p`, [
      `{${categoryIds.join(',')}}`,
      categoryIds.length,
      `FLPD-${tag}-%`,
    ]);
    await sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") select ?::uuid, "id" from "products" where "sku" like ?`, [channel.id, `FLPD-${tag}-%`]);
  }, 120_000);

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from "products" where "sku" like ?`, [`FLPD-${tag}-%`]);
    for (const id of categoryIds) await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/categories/${id}`, cookies: ADMIN });
    await sql(`delete from "sales_channels" where "id" = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it(
    `reports ${rowCount} rows within ${budgetMs} ms and misses no planted defect`,
    async () => {
      const rows: Cells[] = Array.from({ length: rowCount }, (_, i) => {
        const page = Math.floor(i / 2);
        return {
          channel: channel.code,
          code: `p${page}`,
          language: i % 2 === 0 ? 'pl-PL' : 'en-US',
          category: categoryIds[Math.floor(page / VALUES)]!,
          filters: `${attribute}=v${page % VALUES}`,
          slug: `s-${page}`,
          title: `Page ${page}`,
          metaDescription: '',
          heading: `Page ${page}`,
        };
      });
      // Each defect sits in rows of its own page, 250 rows apart, over the whole file. `both` marks
      // one that is the page's, so that its two rows are refused.
      const defects: Array<{ code: string; both?: boolean; plant: (first: Cells, second: Cells, before: Cells) => void }> = [
        { code: 'unknown_channel', plant: (first) => void (first.channel = 'nowhere') },
        { code: 'language_not_offered', plant: (first) => void (first.language = 'de-DE') },
        { code: 'slug_invalid', plant: (first) => void (first.slug = 'Not a slug') },
        { code: 'slug_taken', plant: (first, _second, before) => void (first.slug = before.slug) },
        { code: 'duplicate_row', plant: (first, second) => void (second.language = first.language) },
        { code: 'VALIDATION_FAILED', plant: (first) => void (first.title = '') },
        { code: 'conflicting_page_columns', both: true, plant: (first) => void (first.filters = `${attribute}=v1|v2`) },
        { code: 'code_invalid', both: true, plant: (first, second) => void (first.code = second.code = 'Not a code') },
        { code: 'unknown_category', both: true, plant: (first, second) => void (first.category = second.category = randomUUID()) },
        { code: 'filters_syntax', both: true, plant: (first, second) => void (first.filters = second.filters = attribute) },
        { code: 'attribute_not_filterable', both: true, plant: (first, second) => void (first.filters = second.filters = 'no_such=v1') },
        { code: 'unknown_value', both: true, plant: (first, second) => void (first.filters = second.filters = `${attribute}=nope`) },
        { code: 'duplicate_filters', both: true, plant: (first, second, before) => void (first.filters = second.filters = before.filters) },
      ];
      const planted = new Map<number, string>();
      for (let at = 100, n = 0; at + 1 < rowCount; at += EVERY, n++) {
        const defect = defects[n % defects.length]!;
        defect.plant(rows[at]!, rows[at + 1]!, rows[at - 2]!);
        const refused = defect.both === true ? [at, at + 1] : [defect.code === 'duplicate_row' ? at + 1 : at];
        for (const index of refused) planted.set(index + 2, defect.code);
      }
      const csv = serializeCsv([[...HEADER], ...rows.map((cells) => HEADER.map((column) => cells[column]))]);

      const started = performance.now();
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/import/filter-landing-pages?dryRun=true',
        headers: { 'content-type': 'text/csv' },
        cookies: ADMIN,
        payload: csv,
      });
      const elapsed = performance.now() - started;
      expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
      const report = (res.json() as { data: { summary: Record<string, number>; rows: Array<{ rowNumber: number; outcome: string; code?: string }>; rowsTruncated?: number } }).data;
      console.warn(
        `[218 T084] dry run of ${rowCount} rows (${(csv.length / 1024 / 1024).toFixed(1)} MiB): ${(elapsed / 1000).toFixed(1)} s; ` +
          `${planted.size} planted refusals; ${report.rows.length} rows listed, ${report.rowsTruncated ?? 0} left out`,
      );
      const refused = new Map(report.rows.filter((row) => row.outcome === 'refused').map((row) => [row.rowNumber, row.code]));
      expect(refused).toEqual(planted);
      expect(report.summary).toMatchObject({ created: rowCount - planted.size, refused: planted.size });
      expect(elapsed).toBeLessThanOrEqual(budgetMs);
    },
    Math.max(180_000, budgetMs * 3),
  );
});
