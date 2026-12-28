# Data model: variant gallery and picker data

## 1. New table `product_variant_gallery_items` (owner: `catalog`)

| Column | Type | Notes |
|---|---|---|
| `variant_id` | uuid not null | |
| `gallery_item_id` | uuid not null | |
| `created_at` | timestamptz not null default now() | |

- Primary key: `(variant_id, gallery_item_id)`.
- `variant_id` → `product_variants (id)` and `gallery_item_id` → `gallery_items (id)`, both **on
  delete cascade**. That the two belong to one product is checked by the one Command that writes the
  links, with the product row locked. It is not repeated as a composite key: that would need a
  `product_id` column and a new unique key on `product_variants`.
- Index `(gallery_item_id)` for the cascade from `gallery_items` and the read by image.
- Platform-global (`@GlobalEntity`), like `gallery_items` and `product_variants`.

Why a link to the gallery item, rather than to the asset, or a column on the variant:

- **The gallery item, not the asset.** Roles, alt text and hidden-per-scope all hang on the gallery
  item, so the picker shows the same alt text and hiding as the product gallery. The same asset may
  appear twice in one gallery, so an asset id would be ambiguous.
- **Not a uuid[] column on the variant.** A database cannot cascade an array, so a deleted image
  would leave a dead reference.
- **Per variant, not per option rule.** This is the designer's recommendation (`picker-ui.md`
  decision 7). The admin shows a rule ("Colour: Red") again when the stored set equals it.

**Replace** (delete, then add): the new gallery item has a new id, so the old links go with the old
item. The admin warns about this before a delete that has links (`picker-ui.md` §6).

### Lifecycle

| Event | Effect on links |
|---|---|
| Gallery item deleted (`gallery_item.delete`) | cascade; audit `before.variantIds` lists them |
| Gallery reorder | none (ids are stable) |
| Variant hard-deleted (`product_variant.delete`) | cascade |
| Product soft-deleted | rows stay, with their product. Restoring brings them back. |
| Product hard delete (if it ever happens) | cascade through both FKs |
| Product duplicated | copied with both id maps. The duplicate builds a variant id map, which it does not keep today (`catalog-admin.service.ts` ~1644-1658). |
| Image hidden at channel × language | link kept. The reader drops the image at that scope (FR-012). |

## 2. Storefront product detail (additive, `packages/contracts/src/catalog.ts`)

```ts
variantAxes?: Array<{
  key: string;
  label: string;                       // request language
  valueType: string;                   // the attribute's own
  options: Array<{ value: string; label: string | null }>;   // null: no option of a list (FR-002)
}>;
variants: Array<ProductVariant & {     // existing fields kept, `offered` among them
  values?: Record<string, string>;     // the `value` of its option on each axis
  price?: { amount: string; currency: string } | null;   // on the product page's own read
  galleryItemIds?: string[];           // PR G
}>;
```

A value is the text the shop's form and address name it by: an option's value, `true` or `false`, a
number, a date as stored, or the text itself.

`ProductVariant.stockLevel` stays in the shape, because it is a published read field, and is marked
`@deprecated`: the storefront stops reading it (FR-005).

## 3. Port additions (additive only, per `specs/conventions/contract-surface.md`)

- `CatalogProductVariantRecord.galleryItemIds?: string[]` (read field added).
- `CatalogGalleryBatchItem.galleryItemId?: string` (read field added). With both, feeds can pick a
  variant's images out of `listForProducts`.

## 4. Admin write

`PUT /api/v1/admin/catalog/products/:productId/gallery/:itemId/variants`, body
`{ variantIds: uuid[] }`, which replaces the set of variants the image is for. Permission
`catalog:write`.

The Command is `product.media.update`, objectType `product`, run under the product row lock
like `product.media.update` (`gallery.service.ts:412-459`):

- audit `{ before: { galleryItemId, variantIds }, after: { galleryItemId, variantIds } }`;
- `skipAudit` when nothing changes;
- event `product.updated.v1 { changedFields: ['media'] }`.

Refusals:

- 404 when the item or the product is not found;
- `422 VALIDATION_FAILED` with details naming each id when a variant id is not this product's.

`GET …/products/:productId/variants` adds `galleryItemIds` to each variant, so the editor reads the
links in one request.
