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

"Excludes" below is **structural** (S3). Every non-admin reader goes through one shared helper,
`PUBLIC_LINK_KINDS`, a positive allow-list `kind in ('related','up_sell','cross_sell')`. It is never
written as `kind <> 'accessory'`, so a future stored kind is private by default. The FR-035 canary
group in T029 calls every reader below with one accessory seeded.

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
 * product_assets (the `resolvePrimaryAssetUrls` chain). One entry per requested id, `null` = no image, as
 * `baseImageUrls`. No policy: it answers for any id, so callers pass vetted ids only.
 */
primaryImageUrls(productIds: readonly string[], channelId: string | null, languageCode?: string | null): Promise<Map<string, string | null>>;
```

A new required method: callers are unaffected, and an implementation or a test fake of the port outside
this repository must add it (the changeset says so, T032). `quote_requests` passes only the products of lines
the requesting admin may see.

## 3. Admin product list attribute filter (R-8, Q-10, Q-12)

`GET /api/v1/admin/catalog/products` (`catalog:read`) accepts, in addition to today's parameters:

```text
filter[attr.<key>]=<value>      repeatable; OR within a key, AND across keys and with every other filter
```

- `<key>` must name an attribute with `isFilterable = true`, as on the storefront
  (`catalog-query.service.ts` L1132–1150 checks `isFilterable` only). Otherwise the reply is 400
  `FILTER_NOT_ALLOWED` with `details[].path = 'filter[attr.<key>]'`.
- At most 10 keys and 20 values per key; more → 400 `VALIDATION_FAILED`.
- `<value>` is validated by the attribute's type:
  - number must parse (else 400);
  - boolean must be `true`/`false` (else 400);
  - select/multiselect must be an option value;
  - any other type takes any string.
- **Level** is decided by the attribute's `isVariantAxis`:
  - **product-level** (`false`): containment on Global `products.attribute_values`;
  - **variant-level** (`true`): containment on `product_variants.variant_attribute_values`. All
    variant-level keys of the request must hold on **one and the same** live variant (one `EXISTS` with
    every variant predicate, Q-12). A product without such a variant does not match.
- Each key's predicate is OR-ed over the stored spellings, each in scalar and array form:
  - number: JSON number and decimal string;
  - boolean: JSON boolean and string.
- Product- and variant-level predicates are AND-ed. A product is listed once.
- `pagination.total` and `counts` honour the filter. `resolveProductIds` (bulk "select all matching")
  shares it.
- The admin visibility rules (202, merged) apply as to any request of this route, and the variant
  `EXISTS` ANDs 202's variant-qualification predicate (202 FR-040), so a hidden variant cannot make its
  product match (S1). `resolveProductIds` and `counts` use the same predicate.
- Attribute lookup is exact (a `Map` of `listAll()`; a dotted key or `__proto__` is never a prototype
  hit). There are at most 50 value terms per request in total, and the list and counts queries run
  under `set local statement_timeout = '5s'`. All values are bound parameters (S8).
- `GET /api/v1/admin/catalog/attributes/by-flag?flag=isFilterable` already returns `isVariantAxis`
  (`routes.admin.ts` L1122–1130). The filter bar groups on it, so no change is needed there.
- `ProductBrowserQuery` (`AK/product-browser/product-browser-api.ts`) gains
  `attributeFilters?: Record<string, string[]>`, serialised as above. Level is the server's business;
  the client does not send it.

## 4. Attribute reference input (admin zone contribution, R-6, Q-11)

`CAT/src/admin/zones/AttributeReferenceInput.tsx` is registered in `CAT/src/admin/index.ts` as:

```ts
zoneComponent('settings.setting.input', () => import('./zones/AttributeReferenceInput.js'), {
  match: { referenceSource: 'catalog.attribute' },
  requiredPermission: 'catalog:read',
})
```

- Data: `GET /api/v1/admin/catalog/attributes`. Labels come from the admin's language, falling back to
  the default; the search matches the label and the key.
- Multiple:
  - the chosen attributes form an ordered list, which the operator can reorder (drag, and buttons for
    keyboard users) and remove from;
  - an attribute already in the list is not offered again.
- Single with `referenceFilter = 'single_select'`:
  - only single-select attributes are offered, meaning API type `select` (stored `enum` or `select`);
  - *Clear* sets `''`.
- A stored key that does not resolve, or that resolves to an attribute that is not single-select where
  `single_select` is asked for, shows as an *Unavailable attribute* chip with a remove action. It is
  never dropped silently, and the key is never shown as the label.
- Copy lives in `CAT/i18n/{en,pl}.json` under `settingsAttributeInput.*`.
