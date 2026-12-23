import { describe, expect, expectTypeOf, it } from 'vitest';
import type { FieldPath, ProductImportCell, ProductScopedWriteCell } from './index.js';

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/contracts/ports.md` §4, research R-14) — a products
 * import cell may name any SEO column family, so a column added to `SEO_PRODUCT_FILE_COLUMNS` later
 * (spec 220's `seo:robots`) reaches `importProducts` with no type change. The widening is the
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

  it('leaves FieldPath and the connector cell closed: seo:robots is neither', () => {
    // @ts-expect-error — FieldPath is not widened (its published answers would widen with it).
    const path: FieldPath = 'seo:robots';
    // @ts-expect-error — the connector write keeps FieldPath.
    const cell: ProductScopedWriteCell = { scope: { level: 'global' }, field: 'seo:robots', op: { op: 'empty' } };
    expect([path, cell.field]).toEqual(['seo:robots', 'seo:robots']);
    expectTypeOf<ProductScopedWriteCell['field']>().toEqualTypeOf<FieldPath>();
  });
});
