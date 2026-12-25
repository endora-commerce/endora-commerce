import { describe, expect, expectTypeOf, it } from 'vitest';
import type { BulkImportReport, CatalogBulkImportPort, FieldPath, ProductImportCell, ProductScopedWriteCell, ScopedValuesExport } from './index.js';

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/contracts/ports.md` §4, research R-14) — a products
 * import cell may name any SEO column family, so a column added to `SEO_PRODUCT_FILE_COLUMNS` later
 * (spec 220's `seo:keywords`) reaches `importProducts` with no type change. The widening is the
 * import cell's own, in parameter position: `FieldPath`, which published answers carry, is unchanged.
 */
describe('ProductImportCell.field (spec 216)', () => {
  it('accepts every FieldPath and any seo:<x> family', () => {
    const anyPath = (field: FieldPath): ProductImportCell => ({ scope: { level: 'global' }, field, op: { op: 'empty' } });
    const later: ProductImportCell = { scope: { level: 'global' }, field: 'seo:testOnly', op: { op: 'set', value: 'x' }, column: 'seo:testOnly' };
    expect(anyPath('name').field).toBe('name');
    expect(later.field).toBe('seo:testOnly');
    expectTypeOf<ProductImportCell['field']>().toEqualTypeOf<FieldPath | `seo:${string}`>();
  });

  it('leaves FieldPath and the connector cell closed: seo:keywords is neither', () => {
    // @ts-expect-error — FieldPath is not widened (its published answers would widen with it).
    const path: FieldPath = 'seo:keywords';
    // @ts-expect-error — the connector write keeps FieldPath.
    const cell: ProductScopedWriteCell = { scope: { level: 'global' }, field: 'seo:keywords', op: { op: 'empty' } };
    expect([path, cell.field]).toEqual(['seo:keywords', 'seo:keywords']);
    expectTypeOf<ProductScopedWriteCell['field']>().toEqualTypeOf<FieldPath>();
  });
});

/**
 * Spec 216 (`contracts/ports.md` §4; T009) — `catalogBulkImportPort` gains option members only:
 * `importProducts({ dryRun, writeSeo })` (its answer stays `BulkImportReport`), `exportScopedValues({
 * columns })`, and the export's two optional SEO members over the open `SeoColumnFamily` — never in
 * `columns`, whose `field` stays `FieldPath`.
 */
describe('CatalogBulkImportPort SEO options (spec 216)', () => {
  it('importProducts takes writeSeo and still answers BulkImportReport', () => {
    type Options = NonNullable<Parameters<CatalogBulkImportPort['importProducts']>[1]>;
    const options = { dryRun: true, writeSeo: true } satisfies Options;
    expect(options.writeSeo).toBe(true);
    expectTypeOf<ReturnType<CatalogBulkImportPort['importProducts']>>().toEqualTypeOf<Promise<BulkImportReport>>();
  });

  it('exportScopedValues takes columns all | catalog | seo', () => {
    type Options = NonNullable<Parameters<CatalogBulkImportPort['exportScopedValues']>[0]>;
    expectTypeOf<NonNullable<Options['columns']>>().toEqualTypeOf<'all' | 'catalog' | 'seo'>();
  });

  it('ScopedValuesExport carries optional globalColumns and seoScopedColumns over SeoColumnFamily', () => {
    const exported: ScopedValuesExport = {
      columns: [],
      values: {},
      globalColumns: [{ field: 'seo:keywords' }],
      seoScopedColumns: [{ field: 'seo:keywords', channelId: 'c', channelCode: 'pl_retail', languageCode: null }],
    };
    const minimal: ScopedValuesExport = { columns: [], values: {} };
    expect([exported.globalColumns?.[0]?.field, minimal.globalColumns]).toEqual(['seo:keywords', undefined]);
    expectTypeOf<NonNullable<ScopedValuesExport['globalColumns']>[number]['field']>().toEqualTypeOf<`seo:${string}`>();
    expectTypeOf<NonNullable<ScopedValuesExport['seoScopedColumns']>[number]['field']>().toEqualTypeOf<`seo:${string}`>();
    expectTypeOf<ScopedValuesExport['columns'][number]['field']>().toEqualTypeOf<FieldPath>();
  });
});
