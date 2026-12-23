import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { SeoFileColumn, SeoMetaOverrideReadPort, SeoProductOverrideRow } from '@endora-commerce/contracts';
import { SEO_PRODUCT_FILE_COLUMNS } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { CatalogBulkImportService } from './catalog-bulk-import.service.js';
import type { ScopedImportDeps } from './scoped-values-import.js';

/**
 * Spec 216 (FR-015 – FR-017, FR-060, FR-064; `contracts/ports.md` §4; T117) — the SEO columns of
 * `exportScopedValues`, with `seoMetaOverrideReadPort` faked and the column table injected:
 *
 * - `globalColumns` / `seoScopedColumns` come from the table, in position order, and SEO never enters
 *   `columns`;
 * - a stored value whose key has no table row yields no column, no cell and no error; a row holding
 *   nothing is harmless; a test-only table row exports its values with no other change;
 * - `{ own: { empty: true } }` ⇒ `{ kind: 'empty' }`, `{ own: text }` ⇒ the text as stored;
 * - orphans (a channel the product left, a language the channel dropped) are not exported;
 * - `columns: 'catalog'` reads no SEO; `columns: 'seo'` answers SEO only; with `seo` absent the port is
 *   never resolved.
 */
const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const WEB = '00000000-0000-4000-8000-0000000000c1';
const B2B = '00000000-0000-4000-8000-0000000000c2';

function harness(options: { rows: SeoProductOverrideRow[]; present?: boolean; columns?: readonly SeoFileColumn[]; pageSize?: number; nameOverride?: boolean }) {
  const channels = [
    Object.assign(Object.create(SalesChannel.prototype), { id: B2B, code: 'b2b', languages: ['en-US'], defaultLanguage: 'en-US' }),
    Object.assign(Object.create(SalesChannel.prototype), { id: WEB, code: 'web', languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' }),
  ];
  const em = {
    find: async (entity: unknown) => {
      if (entity === SalesChannel) return channels;
      if ((entity as { name?: string }).name === 'ProductValueOverride' && options.nameOverride) {
        return [{ productId: P1, attributeKey: 'name', channelId: WEB, languageCode: null, value: { v: 'Wiertarka' } }];
      }
      return [];
    },
  } as unknown as EntityManager;
  const pages: Array<{ cursor: string | null; limit: number }> = [];
  const size = options.pageSize ?? 1000;
  const port: Pick<SeoMetaOverrideReadPort, 'listProductOverrides'> = {
    listProductOverrides: vi.fn(async (cursor: string | null, limit: number) => {
      pages.push({ cursor, limit });
      const start = cursor === null ? 0 : Number(cursor);
      const rows = options.rows.slice(start, start + Math.min(limit, size));
      const end = start + rows.length;
      return { rows, next: end < options.rows.length ? String(end) : null };
    }),
  };
  const resolve = vi.fn(() => port);
  const membership = {
    // P2 has left `b2b`; both are sold in `web`.
    filterEntityIdsInChannel: async (channelId: string, _type: string, ids: string[]) => ids.filter((id) => channelId === WEB || id === P1),
    listChannelsForEntity: async () => [],
  };
  const deps = { membership, listAttributes: async () => [], urlKeys: () => ({}) } as unknown as ScopedImportDeps;
  const service = new CatalogBulkImportService({} as CommandBus, membership as never, {
    emFactory: () => em,
    importDeps: deps,
    seoRead: { isPresent: () => options.present ?? true, port: resolve, ...(options.columns ? { columns: options.columns } : {}) },
  });
  return { service, resolve, pages };
}

const own = (value: string) => ({ own: value });

describe('exportScopedValues — the products file SEO columns (216 T117)', () => {
  it('answers Global and scoped SEO columns from the table in position order, never in columns', async () => {
    const { service } = harness({
      nameOverride: true,
      rows: [
        { productId: P1, channelId: null, languageCode: null, values: { ogTitle: own('OG'), title: own('Wiertarka G') } },
        { productId: P1, channelId: WEB, languageCode: 'pl-PL', values: { description: { own: { empty: true } }, title: own('PL') } },
        { productId: P1, channelId: B2B, languageCode: null, values: { title: own('B2B') } },
        { productId: P2, channelId: WEB, languageCode: null, values: { title: own('Web') } },
      ],
    });
    const out = await service.exportScopedValues();
    expect(out.columns).toEqual([{ field: 'name', channelId: WEB, channelCode: 'web', languageCode: null }]);
    expect(out.globalColumns).toEqual([{ field: 'seo:title' }, { field: 'seo:ogTitle' }]);
    expect(out.seoScopedColumns).toEqual([
      { field: 'seo:title', channelId: B2B, channelCode: 'b2b', languageCode: null },
      { field: 'seo:title', channelId: WEB, channelCode: 'web', languageCode: null },
      { field: 'seo:title', channelId: WEB, channelCode: 'web', languageCode: 'pl-PL' },
      { field: 'seo:description', channelId: WEB, channelCode: 'web', languageCode: 'pl-PL' },
    ]);
    expect(out.values[P1]).toEqual({
      'name@web': { kind: 'text', text: 'Wiertarka' },
      'seo:title': { kind: 'text', text: 'Wiertarka G' },
      'seo:ogTitle': { kind: 'text', text: 'OG' },
      'seo:title@web/pl-PL': { kind: 'text', text: 'PL' },
      'seo:description@web/pl-PL': { kind: 'empty' },
      'seo:title@b2b': { kind: 'text', text: 'B2B' },
    });
    expect(out.values[P2]).toEqual({ 'seo:title@web': { kind: 'text', text: 'Web' } });
  });

  it('leaves out orphans: a channel the product left, a language the channel dropped, an unknown channel', async () => {
    const { service } = harness({
      rows: [
        { productId: P2, channelId: B2B, languageCode: null, values: { title: own('left') } },
        { productId: P1, channelId: WEB, languageCode: 'de-DE', values: { title: own('dropped') } },
        { productId: P1, channelId: '00000000-0000-4000-8000-0000000000ff', languageCode: null, values: { title: own('gone') } },
      ],
    });
    const out = await service.exportScopedValues();
    expect(out.seoScopedColumns).toEqual([]);
    expect(out.values).toEqual({});
  });

  it('exports no column, cell or error for a value the table has no row for, and nothing for a row holding nothing', async () => {
    const { service } = harness({
      columns: SEO_PRODUCT_FILE_COLUMNS.filter((column) => column.field !== 'ogImageUrl'),
      rows: [
        { productId: P1, channelId: null, languageCode: null, values: { ogImageUrl: own('/media/x.jpg') } },
        { productId: P2, channelId: null, languageCode: null, values: {} },
        { productId: P2, channelId: WEB, languageCode: null, values: { keywords: own('drill') } },
      ],
    });
    const out = await service.exportScopedValues();
    expect(out.globalColumns).toEqual([]);
    expect(out.seoScopedColumns).toEqual([]);
    expect(out.values).toEqual({});
  });

  it('exports a test-only table row with no other change', async () => {
    const { service } = harness({
      columns: [...SEO_PRODUCT_FILE_COLUMNS, { field: 'testOnly', column: 'seo:testOnly', position: 6, nullCell: 'not_emptyable' }],
      rows: [{ productId: P1, channelId: WEB, languageCode: null, values: { testOnly: own('x'), title: own('T') } }],
    });
    const out = await service.exportScopedValues();
    expect(out.seoScopedColumns!.map((column) => column.field)).toEqual(['seo:title', 'seo:testOnly']);
    expect(out.values[P1]).toEqual({ 'seo:title@web': { kind: 'text', text: 'T' }, 'seo:testOnly@web': { kind: 'text', text: 'x' } });
  });

  it('reads every page of the port, 1 000 rows at a time', async () => {
    const rows = [P1, P2].map((productId) => ({ productId, channelId: null, languageCode: null, values: { title: own(productId) } }));
    const { service, pages } = harness({ rows, pageSize: 1 });
    const out = await service.exportScopedValues();
    expect(pages).toEqual([
      { cursor: null, limit: 1000 },
      { cursor: '1', limit: 1000 },
    ]);
    expect(Object.keys(out.values).sort()).toEqual([P1, P2]);
  });

  it('columns: catalog reads no SEO; columns: seo answers only SEO; seo absent never resolves the port', async () => {
    const rows = [{ productId: P1, channelId: null, languageCode: null, values: { title: own('T') } }];
    const catalogOnly = harness({ rows, nameOverride: true });
    const catalog = await catalogOnly.service.exportScopedValues({ columns: 'catalog' });
    expect(catalogOnly.resolve).not.toHaveBeenCalled();
    expect(catalog).toEqual({ columns: [{ field: 'name', channelId: WEB, channelCode: 'web', languageCode: null }], values: { [P1]: { 'name@web': { kind: 'text', text: 'Wiertarka' } } } });

    const seoOnly = harness({ rows, nameOverride: true });
    const seo = await seoOnly.service.exportScopedValues({ columns: 'seo' });
    expect(seo).toEqual({ columns: [], values: { [P1]: { 'seo:title': { kind: 'text', text: 'T' } } }, globalColumns: [{ field: 'seo:title' }], seoScopedColumns: [] });

    const absent = harness({ rows, present: false, nameOverride: true });
    const off = await absent.service.exportScopedValues();
    expect(absent.resolve).not.toHaveBeenCalled();
    expect(off.globalColumns).toBeUndefined();
    expect(off.seoScopedColumns).toBeUndefined();
    expect(off.columns).toHaveLength(1);
  });
});
