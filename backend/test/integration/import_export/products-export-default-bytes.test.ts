import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCsv, serializeCsv } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { createImportProfile } from '../../helpers/import-profile.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Spec 216 (coordinator ruling 2026-12-23, option A; `contracts/products-csv-seo.md` §6) — SEO columns
 * and the byte order mark are asked for:
 *
 * - the default products export is the file as before 216, with `seo` on and with `seo` off: no byte
 *   order mark, no SEO column, byte for byte the same as `?columns=catalog`, and this file's rows
 *   exactly as the pre-216 export wrote them (fixed columns, then `name@<channel>`);
 * - `?columns=seo` and `?columns=all` start with a byte order mark and carry the SEO columns;
 * - the import accepts each of the three files with and without a byte order mark.
 */
describe('216 — the default products export is unchanged; SEO columns and the BOM are asked for', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let code: string;
  let opted: string;
  const products: string[] = [];
  const skus: string[] = [];
  const overrides: string[] = [];
  const ADMIN = { b2b_session: 'stub-admin-session' };

  const exportRaw = async (columns?: string) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/export/products.csv${columns ? `?columns=${columns}` : ''}`, cookies: ADMIN });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return res.rawPayload;
  };
  const mine = (body: string) => {
    const [header, ...rows] = parseCsv(body);
    const skuAt = header!.indexOf('sku');
    return { header: header!, rows: rows.filter((row) => skus.includes(row[skuAt]!)) };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL']);
    code = (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [channel]))[0]!.code;
    for (let i = 0; i < 2; i++) {
      const id = await fx.product({ channels: [channel], name: `Drill ${i}` });
      products.push(id);
      skus.push((await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [id]))[0]!.sku);
    }
    await fx.save(products[0]!, { channelId: channel }, { name: 'Wiertarka' });
    for (const [productId, channelId, title] of [
      [products[0]!, null, 'Global title'],
      [products[1]!, channel, 'Channel title'],
    ] as const) {
      const id = randomUUID();
      overrides.push(id);
      await fx.sql(
        `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, title, created_at, updated_at) values (?, 'product', ?, ?, ?, now(), now())`,
        [id, productId, channelId, title],
      );
    }
    opted = await createImportProfile(h, { allowSeoColumns: true });
  });

  afterAll(async () => {
    if (h) {
      await fx.sql(`delete from seo_meta_overrides where id = any(?::uuid[])`, [`{${overrides.join(',')}}`]);
      await fx.sql(`delete from import_profiles where id = ?`, [opted]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('writes the default export as before 216, the same with seo on and off and as columns=catalog', async () => {
    const on = await exportRaw();
    const catalog = await exportRaw('catalog');
    const off = await withModuleOff('seo', 'deactivated', () => exportRaw());
    expect(on.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    expect(on.equals(catalog)).toBe(true);
    expect(on.equals(off)).toBe(true);
    const text = on.toString('utf8');
    expect(text.startsWith('id,sku,slug,type,status,visibility,name,description,minOrderQuantity,returnable')).toBe(true);
    expect(text).not.toContain('seo:');
    // This file's rows as the pre-216 export wrote them: the fixed Global columns, then `name@<channel>`.
    const { header, rows } = mine(text);
    const at = header.indexOf(`name@${code}`);
    const slugs = await fx.sql<{ id: string; slug: string }>(`select id::text, slug from products where id = any(?::uuid[])`, [`{${products.join(',')}}`]);
    const slugOf = (id: string) => slugs.find((row) => row.id === id)!.slug;
    expect(rows.map((row) => [...row.slice(0, 10), row[at]])).toEqual([
      [products[0], skus[0], slugOf(products[0]!), 'simple', 'active', 'public', 'Drill 0', 'Global description', 'NULL', 'false', 'Wiertarka'],
      [products[1], skus[1], slugOf(products[1]!), 'simple', 'active', 'public', 'Drill 1', 'Global description', 'NULL', 'false', 'INHERIT'],
    ]);
  });

  it('starts columns=seo and columns=all with a byte order mark and carries the SEO columns', async () => {
    for (const columns of ['seo', 'all']) {
      const raw = await exportRaw(columns);
      expect(raw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), columns).toBe(true);
      const { header } = mine(raw.toString('utf8'));
      expect(header).toEqual(expect.arrayContaining(['seo:title', `seo:title@${code}`]));
      expect(header[0]).toBe(columns === 'seo' ? 'sku' : 'id');
    }
  });

  it('imports each of the three files with and without a byte order mark, writing nothing', async () => {
    const audits = async () =>
      (await fx.sql<{ n: number }>(`select count(*)::int as n from audit_log_entries where object_type = 'product' and object_id = any(?::text[])`, [`{${products.join(',')}}`]))[0]!.n;
    const before = await audits();
    for (const columns of ['catalog', 'seo', 'all']) {
      const { header, rows } = mine((await exportRaw(columns)).toString('utf8'));
      const csv = serializeCsv([header, ...rows]);
      for (const payload of [csv, `\uFEFF${csv}`]) {
        const res = await h.app.inject({
          method: 'POST',
          url: `/api/v1/admin/import/products?profileId=${opted}`,
          cookies: ADMIN,
          headers: { 'content-type': 'text/csv' },
          payload: Buffer.from(payload, 'utf8'),
        });
        expect(res.statusCode, `${columns} ${payload.startsWith('\uFEFF') ? 'with' : 'without'} BOM: ${res.body}`).toBe(200);
        const report = res.json().data as { errors: unknown[]; fieldErrors?: unknown[] };
        expect(report.errors).toEqual([]);
        expect(report.fieldErrors ?? []).toEqual([]);
      }
    }
    expect(await audits()).toBe(before);
  });
});
