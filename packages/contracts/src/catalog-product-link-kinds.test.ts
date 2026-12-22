import { describe, expect, it } from 'vitest';
import {
  adminProductLinkKindSchema,
  bulkCreateLinksRequestSchema,
  productLinkKindSchema,
  productLinkSchema,
} from './catalog.js';

/**
 * `specs/208-quote-line-editing/` T028 (R-5, FR-033–035) — `accessory` is a stored link kind the admin
 * HTTP surface reads and writes, outside the published three-member `ProductLinkKind`: that set sits in
 * read positions of published ports (`CatalogProductLinkRow.kind`), so it stays closed (D-302).
 */
const id = '00000000-0000-4000-8000-000000000001';

describe('product link kinds (spec 208 T028)', () => {
  it('productLinkKindSchema keeps exactly the three public members and refuses accessory', () => {
    expect(productLinkKindSchema.options).toEqual(['related', 'up_sell', 'cross_sell']);
    expect(productLinkKindSchema.safeParse('accessory').success).toBe(false);
  });

  it('adminProductLinkKindSchema accepts the three public kinds and accessory', () => {
    expect(adminProductLinkKindSchema.options).toEqual(['related', 'up_sell', 'cross_sell', 'accessory']);
    for (const kind of adminProductLinkKindSchema.options) {
      expect(adminProductLinkKindSchema.safeParse(kind).success).toBe(true);
    }
    expect(adminProductLinkKindSchema.safeParse('bundle').success).toBe(false);
  });

  it('bulkCreateLinksRequestSchema accepts an accessory link', () => {
    const parsed = bulkCreateLinksRequestSchema.safeParse({ links: [{ targetProductId: id, kind: 'accessory' }] });
    expect(parsed.success).toBe(true);
  });

  it('the admin link reply carries accessory', () => {
    const parsed = productLinkSchema.safeParse({
      id,
      sourceProductId: id,
      targetProductId: '00000000-0000-4000-8000-000000000002',
      kind: 'accessory',
      position: 0,
    });
    expect(parsed.success).toBe(true);
  });
});
