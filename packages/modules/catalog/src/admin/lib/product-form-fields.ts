import type { FieldKeyOf, PRODUCT_FIELD_SET } from '@endora-commerce/contracts';

/**
 * `specs/193-admin-form-extensions/` WP-P1, T055 (`contracts/product-editor-adoption.md` §1) —
 * where each key of `PRODUCT_FIELD_SET` is rendered in the product editor.
 *
 * A field-set key is not the editor's internal `EditorField` path: the attribute set is
 * `product:attributeSetId` there, the categories `product:categoryIds`, an attribute value
 * `attribute:<key>`. The zone mounts are unaffected — each `product.editor.field.after` passes
 * its existing `fieldPath`, which is the key wherever the zone had one (FR-082). This map is what
 * the editor's sections read when they adopt `DeclaredFormSection` (WP-P2 – WP-P7), to hand the
 * effective field of a key to the `EditorField` that renders it. Module-local: no other module
 * renders the product editor.
 *
 * A key the editor renders as one field names its `fieldPath`. A composite rendered as several
 * fields (the gallery, the attachments) and the attribute family name the prefixes of theirs.
 */
export type ProductFieldKey = FieldKeyOf<typeof PRODUCT_FIELD_SET>;

export type ProductEditorField =
  | { readonly fieldPath: string }
  | { readonly fieldPathPrefixes: readonly string[] };

export const PRODUCT_EDITOR_FIELDS: Readonly<Record<ProductFieldKey, ProductEditorField>> = {
  type: { fieldPath: 'product:type' },
  attributeSetId: { fieldPath: 'product:attributeSetId' },
  name: { fieldPath: 'name' },
  urlKey: { fieldPath: 'urlKey' },
  description: { fieldPath: 'description' },
  status: { fieldPath: 'status' },
  audience: { fieldPath: 'audience' },
  window: { fieldPath: 'window' },
  categories: { fieldPath: 'product:categoryIds' },
  gallery: { fieldPathPrefixes: ['gallery:', 'galleryRole:'] },
  attachments: { fieldPathPrefixes: ['attachment:'] },
  'attributeValues.*': { fieldPathPrefixes: ['attribute:'] },
};

const ATTRIBUTE_MEMBER = 'attributeValues.';

/**
 * The `EditorField` path of a key, or of one member of the attribute family
 * (`attributeValues.color` → `attribute:color`, FR-123); `undefined` for a composite rendered as
 * several fields, and for anything that is not a key of the set.
 */
export function editorFieldPathOf(key: string): string | undefined {
  if (key.startsWith(ATTRIBUTE_MEMBER) && key !== 'attributeValues.*') return `attribute:${key.slice(ATTRIBUTE_MEMBER.length)}`;
  const field = Object.prototype.hasOwnProperty.call(PRODUCT_EDITOR_FIELDS, key)
    ? PRODUCT_EDITOR_FIELDS[key as ProductFieldKey]
    : undefined;
  return field !== undefined && 'fieldPath' in field ? field.fieldPath : undefined;
}
