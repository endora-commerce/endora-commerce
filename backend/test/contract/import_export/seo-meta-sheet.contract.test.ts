import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  SEO_META_CHANGED_EVENT,
  SEO_META_SHEET_COLUMNS,
  importExportImportReportSchema,
  parseCsv,
  serializeCsv,
  type ImportExportImportReport,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { setupCatalogVisibilityFixture, type CatalogVisibilityFixture } from '../../helpers/catalog-visibility-fixture.js';
import { SeoMetaSheetFixture } from '../../helpers/seo-meta-sheet-fixture.js';

/**
 * Spec 216 (`contracts/seo-meta-sheet.md`; T076, T123) — the SEO metadata sheet over HTTP: gates,
 * export, check, apply and the round trip, on the real tables and with `seo`'s own report.
 */

const URL = '/api/v1/admin/import/seo-meta';
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const VIEWER = { cookies: { b2b_session: 'stub-settings-viewer-session' } };
const VIEWER_ID = '00000000-0000-4000-8000-0000000000d1';

describe('Import/Export — the SEO metadata sheet (216)', () => {
  let h: BackendServerHandle;
  let f: SeoMetaSheetFixture;
  let vis: CatalogVisibilityFixture;
  const pages: string[] = [];
  const announced: unknown[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new SeoMetaSheetFixture(h);
    vis = await setupCatalogVisibilityFixture(h);
    (h.container.cradle['eventBus'] as { on(name: string, handler: (payload: unknown) => void): void }).on(SEO_META_CHANGED_EVENT, (payload) => {
      announced.push(payload);
    });
  });
  beforeEach(async () => {
    await f.reset();
    announced.length = 0;
  });
  afterAll(async () => {
    if (!h) return;
    await vis?.teardown();
    await f.cleanup();
    for (const id of pages) await f.sql(`delete from cms_pages where id = ?`, [id]);
    await teardownBackendServer(h);
  });

  const exportCsv = async (): Promise<string> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/seo-meta.csv', ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return res.body;
  };
  const post = (csv: string, query = '', as: { cookies: Record<string, string> } = ADMIN) =>
    h.app.inject({ method: 'POST', url: `${URL}${query}`, headers: { 'content-type': 'text/csv' }, payload: csv, ...as });
  const send = async (csv: string, query = ''): Promise<ImportExportImportReport> => {
    const res = await post(csv, query);
    expect(res.statusCode, res.body).toBe(200);
    return importExportImportReportSchema.parse(res.json().data);
  };
  const file = (rows: ReadonlyArray<Partial<Record<string, string>>>): string =>
    serializeCsv([[...SEO_META_SHEET_COLUMNS], ...rows.map((row) => SEO_META_SHEET_COLUMNS.map((column) => row[column] ?? ''))], { neutralise: false });
  const imports = async (): Promise<number> => Number((await f.sql<{ n: string }>(`select count(*)::text as n from seo_meta_imports`))[0]!.n);

  it('is offered to a holder of catalog:write only, and refuses anyone else', async () => {
    const offered = async (as: typeof ADMIN) => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/import-export/entities', ...as });
      return res.json().data.entities.filter((entity: { name: string }) => entity.name === 'seo-meta');
    };
    expect(await offered(ADMIN)).toEqual([
      { name: 'seo-meta', exportHeader: [...SEO_META_SHEET_COLUMNS], importHeader: ['entity_type', 'language'], canExport: true, canImport: true },
    ]);
    await ensureAdminWithRole(h, VIEWER_ID, 'seo_sheet_reader', ['catalog:read']);
    expect(await offered(VIEWER)).toEqual([]);
    expect((await post(file([]), '', VIEWER)).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/seo-meta.csv', ...VIEWER })).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'POST', url: URL, headers: { 'content-type': 'text/csv' }, payload: file([]) })).statusCode).toBe(401);
  });

  it('checks a file, applies it, and exports what it wrote', async () => {
    const [set, inactive, dropped] = (await f.categories(3)) as [string, string, string];
    await f.sql(`update categories set is_active = false where id = ?`, [inactive]);
    await f.override(dropped, { title: 'To be dropped' });
    const page = randomUUID();
    pages.push(page);
    const slug = `sheet-page-${f.run}`;
    await f.sql(
      `insert into cms_pages (id, title, slug, path, created_at, updated_at) values (?, '{"en-US":"Sheet"}'::jsonb, ?, ?, now(), now())`,
      [page, slug, slug],
    );

    const csv = file([
      { entity_type: 'category', id: set, language: 'pl-PL', title: 'Wiertarki', ogImageUrl: 'javascript:x' },
      { entity_type: 'category', key: `sheet-${inactive}`, language: 'pl-PL', title: "'=1+1" },
      { entity_type: 'cms_page', key: slug, language: 'pl-PL', description: 'O nas', ogTitle: 'NULL' },
      { entity_type: 'category', id: dropped, language: 'pl-PL', title: 'INHERIT' },
      { entity_type: 'product', id: set, language: 'pl-PL', title: 'x' },
      { entity_type: 'category', key: 'no-such-category', language: 'pl-PL', title: 'x' },
    ]);
    const expected = {
      imported: 4,
      outcomes: { created: 3, updated: 0, removed: 1, unchanged: 0, refused: 2 },
      errors: [
        { rowNumber: 6, reason: 'product_in_products_file', code: 'product_in_products_file' },
        { rowNumber: 7, reason: 'not_found', code: 'not_found' },
      ],
      fieldErrors: [
        { rowNumber: 2, column: 'ogImageUrl', code: 'unsafe_url' },
        { rowNumber: 4, column: 'ogTitle', code: 'not_emptyable' },
      ],
    };

    expect(await send(csv, '?dryRun=true')).toMatchObject({ dryRun: true, importId: null, ...expected });
    expect(await f.overridesOf(set)).toEqual([]);
    expect(await imports()).toBe(0);

    const applied = await send(csv, '?fileName=seo.csv');
    expect(applied).toMatchObject(expected);
    const listed = await h.app.inject({ method: 'GET', url: '/api/v1/admin/seo/meta-imports', ...ADMIN });
    expect(listed.json().data).toMatchObject([{ id: applied.importId, fileName: 'seo.csv', counts: expected.outcomes, revertible: true }]);
    expect(announced).toHaveLength(1);

    const resolved = await h.app.inject({ method: 'GET', url: `/api/v1/admin/seo/meta/category/${set}?locale=pl-PL`, ...ADMIN });
    expect(resolved.json().data).toMatchObject({ resolved: { title: 'Wiertarki' }, sources: { title: 'set' } });
    expect((await f.overridesOf(inactive)).map((row) => row.title)).toEqual(['=1+1']);
    expect(await f.overridesOf(dropped)).toEqual([]);

    const [, ...exported] = parseCsv(await exportCsv());
    expect(exported).toHaveLength(3);
    expect(exported).toEqual(
      expect.arrayContaining([
        ['category', set, `sheet-${set}`, 'pl-PL', 'Wiertarki', '', '', '', '', '', ''],
        ['category', inactive, `sheet-${inactive}`, 'pl-PL', "'=1+1", '', '', '', '', '', ''],
        ['cms_page', page, slug, 'pl-PL', '', 'O nas', '', '', '', '', ''],
      ]),
    );
  });

  it('imports its own export back without writing anything, an override that holds nothing included', async () => {
    const [full, empty, robotsOnly, canonicalOnly] = (await f.categories(4)) as [string, string, string, string];
    await f.override(robotsOnly, { robots: 'NOINDEX, FOLLOW' });
    await f.override(canonicalOnly, { canonical_kind: 'self' });
    await f.override(full, { title: '-10%', description: 'INHERIT', og_title: "'a", og_description: ' b\nc ', og_image_url: '/a.png', robots: 'NOINDEX, NOFOLLOW', canonical_kind: 'entity', canonical_entity_type: 'category', canonical_entity_id: empty });
    await f.override(full, { title: 'lower case', canonical_kind: 'path', canonical_path: '/pl/c/wiertarki' }, 'pl-pl');
    await f.override(empty);
    const all = () => Promise.all([full, empty, robotsOnly, canonicalOnly].map((id) => f.overridesOf(id)));
    const before = await all();

    const csv = await exportCsv();
    expect(csv.startsWith('\uFEFFentity_type,')).toBe(true);
    expect(parseCsv(csv)).toHaveLength(6);
    expect(await send(csv)).toMatchObject({
      imported: 0,
      outcomes: { created: 0, updated: 0, removed: 0, unchanged: 5, refused: 0 },
      importId: null,
      errors: [],
      fieldErrors: [],
    });
    expect(await all()).toEqual(before);
    expect(await imports()).toBe(0);
    expect(await f.audit('seo_meta_override.import')).toEqual([]);
    expect(announced).toEqual([]);
  });

  it('refuses a file by its header, its encoding or an unknown parameter, and writes nothing', async () => {
    const header = await post('entity_type,language,hreflang\n');
    expect(header.statusCode).toBe(400);
    expect(header.json().error.details).toEqual([{ path: 'header', issue: expect.any(String), code: 'unknown_column', column: 'hreflang' }]);
    const encoding = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { 'content-type': 'text/csv' },
      payload: Buffer.from('entity_type,language,title\ncategory,pl-PL,wie\xbfa\n', 'latin1'),
      ...ADMIN,
    });
    expect(encoding.statusCode).toBe(400);
    expect(encoding.json().error.details).toMatchObject([{ code: 'not_utf8', row: 2 }]);
    expect((await post(file([]), '?flattenChains=true')).statusCode).toBe(400);
    expect(await imports()).toBe(0);
  });

  it('serves an administrator whose product visibility is narrowed: the sheet names no product (FR-046)', async () => {
    for (const { cookies } of [vis.restricted, vis.noCategory]) {
      const checked = await post(file([]), '?dryRun=true', { cookies });
      expect(checked.statusCode, checked.body).toBe(200);
      const exported = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/seo-meta.csv', cookies });
      expect(exported.statusCode, exported.body.slice(0, 200)).toBe(200);
    }
  });
});
