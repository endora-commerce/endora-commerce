import { describe, expect, it } from 'vitest';
import { SEO_PRODUCT_META_MAX, scopedValueChangesSchema, upsertSeoMetaOverrideRequestSchema } from '@endora-commerce/contracts';
import { SEO_META_VALUE_FIELDS, seoMetaValueRefusal } from './seo-meta-value-rules.js';

/** The import files, the SEO screen's save and the product editor's save refuse a text at the same length. */
describe('the length of a metadata value', () => {
  it.each(SEO_META_VALUE_FIELDS)('%s: the import and both saves stop at the same character', (field) => {
    const max = SEO_PRODUCT_META_MAX[field];
    for (const [length, accepted] of [
      [max, true],
      [max + 1, false],
    ] as const) {
      const value = (field === 'ogImageUrl' ? '/' : '').padEnd(length, 'x');
      const op = { op: 'set', value } as const;
      expect(seoMetaValueRefusal(field, op, true)).toBe(accepted ? null : 'too_long');
      expect(upsertSeoMetaOverrideRequestSchema.safeParse({ [field]: value }).success).toBe(accepted);
      expect(scopedValueChangesSchema.safeParse({ seo: { [field]: value } }).success).toBe(accepted);
    }
  });
});
