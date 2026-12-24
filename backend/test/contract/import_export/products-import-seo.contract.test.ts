import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, importExportImportReportSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { createImportProfile } from '../../helpers/import-profile.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { setupCatalogVisibilityFixture, type CatalogVisibilityFixture } from '../../helpers/catalog-visibility-fixture.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * Spec 216 (FR-001 – FR-007, FR-010, FR-011, FR-040, FR-046; `contracts/products-csv-seo.md` §3; T032)
 * — `POST /api/v1/admin/import/products?profileId=&dryRun=` with `seo:*` columns, end to end, for the
 * four rows of the profile × presence table:
 *
 * | `allowSeoColumns` | `seo` | answer |
 * | --- | --- | --- |
 * | false | on | the SEO columns ignored with `seo_columns_ignored`, the rest applies |
 * | true | on | the SEO cells written (dry run first: validated, nothing written) |
 * | false | off | as the first row: a nightly sync keeps working |
 * | true | off | `400 VALIDATION_FAILED`, one header issue per SEO column, nothing written |
 *
 * and a narrowed administrator (spec 202) is refused the file `403`, SEO columns or not.
 */
describe('216 — the products import with SEO columns [contract]', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let vis: CatalogVisibilityFixture;
  let channel: string;
  let code: string;
  let product: string;
  let sku: string;
  let ignoring: string;
  let writing: string;
  const ADMIN = { b2b_session: 'stub-admin-session' };

  const post = (profileId: string, csv: string, options: { dryRun?: boolean; cookies?: Record<string, string>; language?: string } = {}) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/import/products?profileId=${profileId}${options.dryRun ? '&dryRun=true' : ''}`,
      cookies: options.cookies ?? ADMIN,
      headers: { 'content-type': 'text/csv', ...(options.language ? { 'accept-language': options.language } : {}) },
      payload: csv,
    });
  const seoRows = () =>
    fx.sql<{ sales_channel_id: string | null; locale: string | null; title: string | null; og_title: string | null }>(
      `select sales_channel_id::text, locale, title, og_title from seo_meta_overrides where entity_type = 'product' and entity_id = ?
        order by sales_channel_id nulls first, locale nulls first`,
      [product],
    );
  const nameAt = async () =>
    (
      await fx.sql<{ v: string }>(
        `select value->>'v' as v from product_value_overrides where product_id = ? and attribute_key = 'name' and channel_id = ? and language_code is null`,
        [product, channel],
      )
    )[0]?.v;

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    code = (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [channel]))[0]!.code;
    product = await fx.product({ channels: [channel] });
    sku = (await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [product]))[0]!.sku;
    ignoring = await createImportProfile(h);
    writing = await createImportProfile(h, { allowSeoColumns: true });
    vis = await setupCatalogVisibilityFixture(h);
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await fx.sql(`delete from seo_meta_overrides where entity_id = ?`, [product]);
      await fx.sql(`delete from import_profiles where id in (?, ?)`, [ignoring, writing]);
      await vis?.teardown();
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('ignores the SEO columns through a profile without the opt-in and applies the rest (seo on)', async () => {
    const res = await post(ignoring, `sku,name@${code},seo:title,seo:title@${code}/pl-PL\n${sku},Ignored-on,Tytuł,Tytuł PL\n`);
    expect(res.statusCode, res.body).toBe(200);
    const report = importExportImportReportSchema.parse((res.json() as { data: unknown }).data);
    expect(report.warnings).toEqual([
      { kind: 'seo_columns_ignored', columns: ['seo:title', `seo:title@${code}/pl-PL`], cells: 2, profileSetting: 'allowSeoColumns' },
    ]);
    expect(report.imported).toBe(1);
    expect(await nameAt()).toBe('Ignored-on');
    expect(await seoRows()).toEqual([]);
  });

  it('validates on the dry run and writes nothing, then writes the SEO cells through an opted-in profile (seo on)', async () => {
    const long = 'T'.repeat(61);
    const csv = `sku,seo:title,seo:ogTitle@${code},seo:ogImageUrl,seo:title@${code}/pl-PL\n${sku},${long},OG kanał,javascript:alert(1),Tytuł PL\n`;
    const dry = await post(writing, csv, { dryRun: true });
    expect(dry.statusCode, dry.body).toBe(200);
    const dryReport = importExportImportReportSchema.parse((dry.json() as { data: unknown }).data);
    expect(dryReport).toMatchObject({
      dryRun: true,
      imported: 1,
      fieldErrors: [{ rowNumber: 2, column: 'seo:ogImageUrl', code: 'unsafe_url' }],
      warnings: [{ kind: 'seo_display_length', column: 'seo:title', limit: 60, rows: 1, firstRows: [2] }],
    });
    expect(await seoRows()).toEqual([]);

    const applied = await post(writing, csv);
    expect(applied.statusCode, applied.body).toBe(200);
    const report = importExportImportReportSchema.parse((applied.json() as { data: unknown }).data);
    expect(report.fieldErrors).toEqual([{ rowNumber: 2, column: 'seo:ogImageUrl', code: 'unsafe_url' }]);
    expect(await seoRows()).toEqual([
      { sales_channel_id: null, locale: null, title: long, og_title: null },
      { sales_channel_id: channel, locale: null, title: null, og_title: 'OG kanał' },
      { sales_channel_id: channel, locale: 'pl-PL', title: 'Tytuł PL', og_title: null },
    ]);
    const audits = await fx.sql<{ n: number }>(
      `select count(*)::int as n from audit_log_entries where action = 'product.scoped_values.import' and object_id = ?`,
      [product],
    );
    expect(audits[0]!.n).toBeGreaterThanOrEqual(1);
  });

  it('ignores the SEO columns through a profile without the opt-in while seo is off', async () => {
    await withModuleOff('seo', 'deactivated', async () => {
      const res = await post(ignoring, `sku,name@${code},seo:title\n${sku},Ignored-off,Changed while off\n`);
      expect(res.statusCode, res.body).toBe(200);
      const report = importExportImportReportSchema.parse((res.json() as { data: unknown }).data);
      expect(report.warnings).toEqual([{ kind: 'seo_columns_ignored', columns: ['seo:title'], cells: 1, profileSetting: 'allowSeoColumns' }]);
      expect(await nameAt()).toBe('Ignored-off');
    });
    expect((await seoRows())[0]!.title).toBe('T'.repeat(61));
  });

  // `VALIDATION_FAILED` keeps its written message and details in every language by the platform's rule
  // (`error-envelope.ts`: the code carries machine tokens), like every other products-file header
  // error; the admin shows the header issues it names.
  it('refuses the file through an opted-in profile while seo is off, naming each SEO column, writing nothing', async () => {
    await withModuleOff('seo', 'deactivated', async () => {
      const res = await post(writing, `sku,name@${code},seo:title,seo:ogTitle@${code}\n${sku},Refused-off,x,y\n`, { language: 'pl' });
      expect(res.statusCode, res.body).toBe(400);
      const error = (res.json() as { error: { code: string; message: string; details: Array<{ path: string; issue: string }> } }).error;
      expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(error.message).toMatch(/^The products file is not valid: seo:title: SEO is switched off/);
      expect(error.details).toEqual([
        { path: 'header', issue: 'seo:title: SEO is switched off; remove the column or use a profile that does not allow SEO columns', code: 'seo_switched_off', column: 'seo:title' },
        {
          path: 'header',
          issue: `seo:ogTitle@${code}: SEO is switched off; remove the column or use a profile that does not allow SEO columns`,
          code: 'seo_switched_off',
          column: `seo:ogTitle@${code}`,
        },
      ]);
      expect(await nameAt()).toBe('Ignored-off');
    });
  });

  it('refuses a narrowed administrator 403 for a file with SEO columns (FR-046)', async () => {
    for (const cookies of [vis.restricted.cookies, vis.noCategory.cookies]) {
      const res = await post(writing, `sku,seo:title\n${sku},x\n`, { cookies, dryRun: true });
      expect(res.statusCode, res.body).toBe(403);
    }
  });

  it('refuses a narrowed administrator 403 on the products export, SEO columns or not (FR-046, T048)', async () => {
    for (const cookies of [vis.restricted.cookies, vis.noCategory.cookies]) {
      for (const query of ['', '?columns=seo', '?columns=catalog']) {
        const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/export/products.csv${query}`, cookies });
        expect(res.statusCode, res.body).toBe(403);
      }
    }
  });
});
