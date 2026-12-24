import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ScopedValuesExport } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Spec 216 (FR-015 – FR-017, FR-064; `contracts/ports.md` §4; T042) — `catalogBulkImportPort.exportScopedValues`
 * on Postgres with the real `seoMetaOverrideReadPort`:
 *
 * - Global SEO values under `globalColumns`, scoped ones under `seoScopedColumns` (never `columns`),
 *   both in table position order;
 * - orphans (a channel the product left, a language the channel dropped) are not exported;
 * - `columns: 'catalog'` returns no SEO column, `columns: 'seo'` only SEO columns;
 * - with `seo` off, no SEO column (the port is not resolved: the probe answers first).
 */
describe('216 — the products export reads the SEO overrides (T042)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let code: string;
  let sold: string;
  let left: string;
  const ids: string[] = [];

  const exportScoped = (options?: { columns?: 'all' | 'catalog' | 'seo' }) =>
    withSystemScope('216 export test', () =>
      (h.container.cradle as unknown as { catalogBulkImportPort: { exportScopedValues(o?: unknown): Promise<ScopedValuesExport> } }).catalogBulkImportPort.exportScopedValues(options),
    );
  const insert = async (productId: string, channelId: string | null, locale: string | null, values: Record<string, string>) => {
    const id = randomUUID();
    ids.push(id);
    await fx.sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, locale, title, description, og_title, og_description, og_image_url, created_at, updated_at)
       values (?, 'product', ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
      [id, productId, channelId, locale, values['title'] ?? null, values['description'] ?? null, values['ogTitle'] ?? null, values['ogDescription'] ?? null, values['ogImageUrl'] ?? null],
    );
  };
  /** The part of an answer about this file's channel and products. */
  const mine = (out: ScopedValuesExport) => ({
    globalColumns: out.globalColumns,
    seoScoped: (out.seoScopedColumns ?? []).filter((c) => c.channelId === channel).map((c) => ({ field: c.field, languageCode: c.languageCode })),
    catalog: out.columns.filter((c) => c.channelId === channel).map((c) => c.field),
    sold: out.values[sold],
    left: out.values[left],
  });

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    code = (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [channel]))[0]!.code;
    sold = await fx.product({ channels: [channel] });
    left = await fx.product({ channels: [channel] });
    await insert(sold, null, null, { ogTitle: 'OG G', title: 'Title G' });
    await insert(sold, channel, null, { description: '' });
    await insert(sold, channel, 'pl-PL', { title: 'Tytuł PL' });
    await insert(sold, channel, 'de-DE', { title: 'dropped language' });
    await insert(left, channel, null, { title: 'left the channel' });
    await insert(left, null, null, { ogImageUrl: '/media/left.jpg' });
    await fx.sql(`delete from sales_channel_products where product_id = ? and sales_channel_id = ?`, [left, channel]);
    // A name override, so `catalog`'s own scoped column is there to compare with.
    await fx.sql(
      `insert into product_value_overrides (id, product_id, attribute_key, channel_id, language_code, value, created_at, updated_at)
       values (?, ?, 'name', ?, null, '{"v":"Wiertarka"}'::jsonb, now(), now())`,
      [randomUUID(), sold, channel],
    );
  });

  afterAll(async () => {
    if (h) {
      await fx.sql(`delete from seo_meta_overrides where id = any(?::uuid[])`, [`{${ids.join(',')}}`]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('answers Global and scoped SEO columns in table order, leaving orphans out', async () => {
    const out = mine(await exportScoped());
    expect(out.globalColumns!.map((c) => c.field)).toEqual(expect.arrayContaining(['seo:title', 'seo:ogTitle', 'seo:ogImageUrl']));
    const order = out.globalColumns!.map((c) => c.field).filter((f) => ['seo:title', 'seo:ogTitle', 'seo:ogImageUrl'].includes(f));
    expect(order).toEqual(['seo:title', 'seo:ogTitle', 'seo:ogImageUrl']);
    expect(out.seoScoped).toEqual([
      { field: 'seo:title', languageCode: 'pl-PL' },
      { field: 'seo:description', languageCode: null },
    ]);
    expect(out.catalog).toEqual(['name']);
    expect(out.sold).toEqual({
      [`name@${code}`]: { kind: 'text', text: 'Wiertarka' },
      'seo:title': { kind: 'text', text: 'Title G' },
      'seo:ogTitle': { kind: 'text', text: 'OG G' },
      [`seo:description@${code}`]: { kind: 'empty' },
      [`seo:title@${code}/pl-PL`]: { kind: 'text', text: 'Tytuł PL' },
    });
    // Global is no channel's: the product that left the channel keeps its Global value, not the scoped one.
    expect(out.left).toEqual({ 'seo:ogImageUrl': { kind: 'text', text: '/media/left.jpg' } });
  });

  it('columns: catalog answers no SEO column; columns: seo only SEO columns', async () => {
    const catalog = await exportScoped({ columns: 'catalog' });
    expect(catalog.globalColumns).toBeUndefined();
    expect(catalog.seoScopedColumns).toBeUndefined();
    expect(Object.keys(catalog.values[sold] ?? {})).toEqual([`name@${code}`]);
    const seo = await exportScoped({ columns: 'seo' });
    expect(seo.columns).toEqual([]);
    expect(Object.keys(seo.values[sold] ?? {}).sort()).toEqual(['seo:ogTitle', 'seo:title', `seo:description@${code}`, `seo:title@${code}/pl-PL`].sort());
  });

  it('answers no SEO column while seo is off, and the same file again when it is back', async () => {
    const before = mine(await exportScoped());
    await withModuleOff('seo', 'deactivated', async () => {
      const off = await exportScoped();
      expect(off.globalColumns).toBeUndefined();
      expect(off.seoScopedColumns).toBeUndefined();
      expect(off.values[sold]).toEqual({ [`name@${code}`]: { kind: 'text', text: 'Wiertarka' } });
    });
    expect(mine(await exportScoped())).toEqual(before);
  });
});
