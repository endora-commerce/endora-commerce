import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCsv, serializeCsv } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { createImportProfile } from '../../helpers/import-profile.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Spec 216 (SC-002 at fixture scale, FR-016, FR-018, FR-064; `contracts/products-csv-seo.md` §6; T046) —
 * export → import of the unchanged products file writes nothing, SEO columns included: through an
 * opted-in profile (every SEO cell decodes to what is stored), and through a profile without the
 * opt-in (the SEO columns are ignored). Products with and without a Global SEO value; one whose Global
 * override holds only an image URL; one with an empty override and scoped values. No audit entry, no
 * `product.updated.v1`, the stored overrides intact. `columns=catalog` + `columns=seo` round-trip the
 * same as two files.
 *
 * The 500-column refusal is held by `products.adapter.test.ts` (T044): a fixture of 490 scoped catalog
 * columns on Postgres would cost minutes of setup for the same branch.
 */
describe('216 — the products file round-trips its SEO columns (T046)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let opted: string;
  let plain: string;
  const products: string[] = [];
  const skus: string[] = [];
  const overrideIds: string[] = [];
  const events: string[] = [];
  const ADMIN = { b2b_session: 'stub-admin-session' };

  const insert = async (productId: string, channelId: string | null, locale: string | null, values: Record<string, string>) => {
    const id = randomUUID();
    overrideIds.push(id);
    await fx.sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, locale, title, description, og_title, og_description, og_image_url, robots, canonical_kind, canonical_path, created_at, updated_at)
       values (?, 'product', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
      [id, productId, channelId, locale, values['title'] ?? null, values['description'] ?? null, values['ogTitle'] ?? null, values['ogDescription'] ?? null, values['ogImageUrl'] ?? null,
        values['robots'] ?? null, values['canonicalKind'] ?? null, values['canonicalPath'] ?? null],
    );
  };
  const stored = () =>
    fx.sql(
      `select entity_id::text, sales_channel_id::text, locale, title, description, og_title, og_description, og_image_url, robots, canonical_kind, canonical_path, updated_at::text
         from seo_meta_overrides where entity_id = any(?::uuid[]) order by entity_id, sales_channel_id nulls first, locale nulls first`,
      [`{${products.join(',')}}`],
    );
  const audits = async () =>
    (
      await fx.sql<{ n: number }>(`select count(*)::int as n from audit_log_entries where object_type = 'product' and object_id = any(?::text[])`, [`{${products.join(',')}}`])
    )[0]!.n;
  /** The export, cut down to this file's products. */
  /** `all` unless told otherwise: the default export is catalog-only (coordinator ruling 2026-12-23). */
  const exported = async (columns = 'all') => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/export/products.csv?columns=${columns}`, cookies: ADMIN });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.body.startsWith('\uFEFF')).toBe(columns !== 'catalog');
    const [header, ...rows] = parseCsv(res.body);
    const skuAt = header!.indexOf('sku');
    return { header: header!, rows: rows.filter((row) => skus.includes(row[skuAt]!)) };
  };
  const reimport = async (profileId: string, file: { header: string[]; rows: string[][] }) => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/import/products?profileId=${profileId}`,
      cookies: ADMIN,
      headers: { 'content-type': 'text/csv' },
      payload: '\uFEFF' + serializeCsv([file.header, ...file.rows]),
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { imported: number; errors: unknown[]; fieldErrors?: unknown[]; warnings?: Array<{ kind: string }> } }).data;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    for (let i = 0; i < 5; i++) {
      const id = await fx.product({ channels: [channel] });
      products.push(id);
      skus.push((await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [id]))[0]!.sku);
    }
    await insert(products[0]!, null, null, { title: '=Wiertarka', description: 'Opis', canonicalKind: 'self' });
    await insert(products[0]!, channel, 'pl-PL', { title: '-Tytuł PL', ogTitle: '' });
    // products[1] holds no SEO value.
    await insert(products[2]!, null, null, { ogImageUrl: '/media/only-image.jpg' });
    await insert(products[3]!, null, null, { description: '' });
    await insert(products[3]!, channel, null, { ogDescription: 'Kanał', robots: 'NOINDEX, FOLLOW', canonicalKind: 'path', canonicalPath: '/pl/c/wiertarki' });
    await insert(products[4]!, null, null, { robots: 'NOINDEX, FOLLOW' });
    opted = await createImportProfile(h, { allowSeoColumns: true });
    plain = await createImportProfile(h);
    h.eventBus.on('product.updated.v1' as never, (payload: unknown) => {
      const { productId } = payload as { productId: string };
      if (products.includes(productId)) events.push(productId);
    });
  });

  afterAll(async () => {
    if (h) {
      await fx.sql(`delete from seo_meta_overrides where id = any(?::uuid[])`, [`{${overrideIds.join(',')}}`]);
      await fx.sql(`delete from import_profiles where id in (?, ?)`, [opted, plain]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('exports each stored value as its cell: empty Global cell without a value, INHERIT scoped, NULL for empty, the guard', async () => {
    const { header, rows } = await exported();
    const code = (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [channel]))[0]!.code;
    const cell = (product: number, column: string) => rows.find((row) => row[header.indexOf('sku')] === skus[product])![header.indexOf(column)];
    expect(cell(0, 'seo:title')).toBe("'=Wiertarka");
    expect(cell(1, 'seo:title')).toBe('');
    expect(cell(2, 'seo:ogImageUrl')).toBe('/media/only-image.jpg');
    expect(cell(3, 'seo:description')).toBe('NULL');
    expect(cell(0, `seo:title@${code}/pl-PL`)).toBe("'-Tytuł PL");
    expect(cell(0, `seo:ogTitle@${code}/pl-PL`)).toBe('NULL');
    expect(cell(1, `seo:title@${code}/pl-PL`)).toBe('INHERIT');
    expect(cell(3, `seo:ogDescription@${code}`)).toBe('Kanał');
    expect(cell(0, 'seo:canonical')).toBe('self');
    expect(cell(1, 'seo:canonical')).toBe('');
    expect(cell(3, `seo:robots@${code}`)).toBe('NOINDEX, FOLLOW');
    expect(cell(0, `seo:robots@${code}`)).toBe('INHERIT');
    expect(cell(3, `seo:canonical@${code}`)).toBe('/pl/c/wiertarki');
    expect([cell(4, 'seo:robots'), cell(4, 'seo:title')]).toEqual(['NOINDEX, FOLLOW', '']);
  });

  it('re-imports unchanged through an opted-in profile and through one without the opt-in, writing nothing', async () => {
    const before = await stored();
    const auditsBefore = await audits();
    events.length = 0;
    const file = await exported();
    for (const profile of [opted, plain]) {
      const report = await reimport(profile, file);
      expect(report.errors).toEqual([]);
      expect(report.fieldErrors ?? []).toEqual([]);
    }
    expect(await stored()).toEqual(before);
    expect(await audits()).toBe(auditsBefore);
    expect(events).toEqual([]);
  });

  it('round-trips columns=catalog and columns=seo as two files', async () => {
    const before = await stored();
    const auditsBefore = await audits();
    events.length = 0;
    const catalog = await exported('catalog');
    expect(catalog.header.some((column) => column.startsWith('seo:'))).toBe(false);
    const seo = await exported('seo');
    expect(seo.header[0]).toBe('sku');
    expect(seo.header.slice(1).every((column) => column.startsWith('seo:'))).toBe(true);
    for (const file of [catalog, seo]) {
      const report = await reimport(opted, file);
      expect(report.errors).toEqual([]);
      expect(report.fieldErrors ?? []).toEqual([]);
    }
    expect(await stored()).toEqual(before);
    expect(await audits()).toBe(auditsBefore);
    expect(events).toEqual([]);
  });
});
