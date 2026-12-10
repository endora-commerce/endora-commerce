# Contract: catalogue changes (`catalog`, `packages/contracts/src/catalog.ts`)

## 1. Accessory link kind (R-5)

| Symbol | Change | Contract-surface judgement |
| --- | --- | --- |
| `productLinkKindSchema` / `ProductLinkKind` | **unchanged** (3 members) | closed set in port read positions; untouched (D-302) |
| `adminProductLinkKindSchema` / `AdminProductLinkKind` | **new**: `'related' \| 'up_sell' \| 'cross_sell' \| 'accessory'` | new export |
| `bulkCreateLinksRequestSchema.links[].kind` | `productLinkKindSchema` → `adminProductLinkKindSchema` | HTTP write: accepted values widen (compatible) |
| `productLinkSchema.kind` (admin link reply) | → `adminProductLinkKindSchema` | HTTP admin reply; not a port type |
| `CatalogProductLinkRow.kind` | **unchanged** | port read type; existing methods never return `accessory` |
| `CatalogProductReadPort.listAccessoryLinksBySourceIds(ids: readonly string[]): Promise<CatalogAccessoryLinkRow[]>` | **new method** | new port method entry (stable, `call`) |
| `CatalogAccessoryLinkRow` | **new** `{ id, sourceProductId, targetProductId, position }` | new type |
| `CatalogProductLinkPort` (`bulkCreate`, `listForAdmin`, `removeLink`) | **unchanged**; bound to a narrowing adapter over the internal service (research R-5 *Writes*) | no change |
| `CatalogCreateProductLinkInput.kind` | **unchanged** (3 members) | port input; accessory links are written only by the admin HTTP routes |

Same "no policy" doc text as `listLinksBySourceIds`: callers pass vetted ids. `quote_requests` passes
ids from a `catalog:read` admin's picker batch or from its own quote's lines.

### 1.1 Readers and their kind filtering after the change

| Reader | No-kind behaviour after 208 |
| --- | --- |
| `ProductLinkService.listForStorefront` (public `/links`, PDP detail, external API detail) | excludes `accessory` |
| public `GET /api/v1/catalog/products/:idOrSlug/links?kind=accessory` | 400 (parsed by the unchanged 3-member schema) |
| `CatalogProductReadService.listLinksBySourceIds` (port) | excludes `accessory` |
| `CatalogProductLinkPort.listForAdmin` (port) | excludes `accessory` |
| admin HTTP `GET /api/v1/admin/catalog/products/:id/links` | **includes** `accessory` (internal method `listForAdminEditor`) |
| admin `POST …/links`, `DELETE …/links/:linkId`, `PUT …/links/:kind/order` | accept `accessory` (`catalog:write`, `product_link.*` commands, unchanged) |
| product duplicate (`catalog-admin.service.ts` L1505) | copies every kind (unchanged) |

### 1.2 Admin product editor

`CAT/admin/pages/ProductEditor.tsx` `LINK_KINDS` (L1922) gains `'accessory'` (last). The
`byKind` record and the per-kind sub-table follow. Labels go in `productEditor.links.kind.accessory`
(`CAT/i18n/{en,pl}.json`). No storefront code changes (FR-035).

## 2. Primary image port (R-7)

`CatalogGalleryPort` (container `galleryService`) gains:

```ts
/**
 * The admin/listing thumbnail of each product: thumbnail → base_image → first by position → legacy
 * product_assets (the `resolvePrimaryAssetUrls` chain). Absent key = no image. No policy: vetted ids only.
 */
primaryImageUrls(productIds: readonly string[], channelId: string, languageCode?: string): Promise<Map<string, string>>;
```

## 3. Admin product list attribute filter (R-8)

`GET /api/v1/admin/catalog/products` (`catalog:read`) accepts, in addition to today's parameters:

```text
filter[attr.<key>]=<value>      repeatable; OR within a key, AND across keys and with every other filter
```

- `<key>` must name an attribute with `isFilterable = true` and `isVariantAxis = false`; otherwise 400
  `VALIDATION_ERROR` with `details[].path = ['filter', 'attr.<key>']`.
- At most 10 keys and 20 values per key; more → 400.
- `<value>` is validated by the attribute's type: number must parse (else 400), boolean must be
  `true`/`false` (else 400), select/multiselect is an option value, otherwise any string.
- Matching is containment on Global `products.attribute_values`, OR-ed over the stored spellings
  (number: JSON number and decimal string; boolean: JSON boolean and string), each in scalar and array
  form (research R-8).
- `pagination.total` and `counts` honour the filter. `resolveProductIds` (bulk "select all matching")
  shares it.
- `ProductBrowserQuery` (`AK/product-browser/product-browser-api.ts`) gains
  `attributeFilters?: Record<string, string[]>`, serialised as above.
