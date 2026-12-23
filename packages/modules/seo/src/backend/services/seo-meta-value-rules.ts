import { ogImageUrlSchema, type ScopedWriteOp, type SeoProductMetaField } from '@endora-commerce/contracts';

/**
 * The value rules of `seo`'s metadata fields — one statement, read by the product write port
 * (`product-meta-write.ts`, its defence at the write) and by the import files' per-cell check
 * (spec 216, `seo-file-columns.ts`), so a file refuses exactly what the editor's save refuses.
 */

const MAX_LENGTH: Readonly<Record<SeoProductMetaField, number>> = {
  title: 160,
  description: 400,
  ogTitle: 160,
  ogDescription: 400,
  ogImageUrl: 2048,
};

/**
 * An `og:image` URL: `http(s)` with no credentials, or a site-relative path (R21). Checked at write
 * time only — by the product write port, the import check and the legacy PUT (`ogImageUrlSchema`) — so no unsafe value is ever
 * stored; the render path does not re-check it.
 */
export function isSafeOgImageUrl(value: string): boolean {
  return ogImageUrlSchema.safeParse(value).success && !/^https?:\/\/[^/?#]*@/i.test(value);
}

/**
 * The value rules of one SEO field, shared by the product write port and the import files' per-cell check
 * (spec 216, `seo-file-columns.ts`): `inherit` where there is nothing to inherit from
 * (`inherit_at_global`), a set value that is not a non-empty text (`invalid`), over the field's length
 * (`too_long`), an image URL that is not `http(s)` without credentials nor a site-relative path
 * (`unsafe_url`), an op other than `set`, `empty` or `inherit` (`invalid`). `null` = accepted.
 */
export function seoMetaValueRefusal(
  field: SeoProductMetaField,
  op: ScopedWriteOp<string>,
  inheritable: boolean,
): 'inherit_at_global' | 'invalid' | 'too_long' | 'unsafe_url' | null {
  if (op.op === 'inherit') return inheritable ? null : 'inherit_at_global';
  if (op.op === 'empty') return null;
  // Anything but the three ops is refused: the write would otherwise read it as "no value" and clear
  // what is stored.
  if (op.op !== 'set') return 'invalid';
  if (typeof op.value !== 'string' || op.value === '') return 'invalid';
  if (op.value.length > MAX_LENGTH[field]) return 'too_long';
  if (field === 'ogImageUrl' && !isSafeOgImageUrl(op.value)) return 'unsafe_url';
  return null;
}

/** The fields {@link seoMetaValueRefusal} knows: `seo`'s five metadata values. */
export const SEO_META_VALUE_FIELDS = Object.keys(MAX_LENGTH) as readonly SeoProductMetaField[];

