---
"@endora-commerce/mod-catalog": minor
---

Products can be linked as **accessories**, an admin-only link kind beside related, up-sell and cross-sell. A migration widens the `product_links` kind check; its `down()` deletes accessory links before restoring the old check.

- The admin link routes (`GET`, `POST`, `DELETE` and `PUT …/links/:kind/order` under `/api/v1/admin/catalog/products/:id/links`) read and write `accessory` with the same permissions and audit entries as the other kinds. The same target may be both a cross-sell and an accessory of one product. Product duplication copies accessory links.
- Accessories never leave the admin: the public `GET /api/v1/catalog/products/:idOrSlug/links` (where `?kind=accessory` answers 400), the product detail `links`, the API-key external detail, the cart up-sell strip, `catalogProductReadPort.listLinksBySourceIds` and the `productLinkService` port all read through one positive allow-list of the three public kinds.
- The published `productLinkService` port writes the public kinds only: its `bulkCreate` refuses a batch naming any other kind with `400 VALIDATION_FAILED` at `links[<i>].kind`, before anything is written.
- `catalogProductReadPort.listAccessoryLinksBySourceIds` answers them for admin features such as quote accessory suggestions.
- The product editor's links tab has an *Accessories* sub-table and offers *Accessory* in the kind select; an empty list says that accessories are kept for the admin panel and never shown to customers. No admin screen suggests accessories yet; `POST /api/v1/admin/quote-requests/accessory-suggestions` (`@endora-commerce/mod-quote-requests`) answers them through the admin API.

The admin product list (`GET /api/v1/admin/catalog/products`) filters by attribute values with repeatable `filter[attr.<key>]=<value>` parameters: OR within a key, AND across keys and with every other filter. The key must be a filterable attribute (else `400 FILTER_NOT_ALLOWED`) and each value must fit its type (else `400 VALIDATION_FAILED` at `filter[attr.<key>]`); a number value is a plain decimal — an optional sign, digits with an optional fraction, an optional exponent — and finite, so `0x10`, `0b1` or `Infinity` is refused. The list's statements run with a 5-second `statement_timeout` while the filter is present; a filter running past it answers `400 VALIDATION_FAILED` with `details: [{ path: 'filter', issue: 'attribute_filter_too_broad' }]`, asking to narrow it (a search term, a category, fewer values). No admin screen offers the filter yet. A variant-axis attribute is matched on the product's live variants, every such key on one and the same variant, and a variant hidden from the administrator by product visibility rules never makes its product match. The page and `pagination.total` honour the filter; the tab `counts` ignore it, as they ignore every other filter. "Select all matching" (`POST …/products/resolve-ids`) takes the same filter as `attributeFilters: [{ key, values }]`. `GET /api/v1/admin/catalog/attributes/by-flag` additionally answers `isVariantAxis` on every row and `options: [{ value, label, labelDefault }]` on select, multiselect and enum rows.

**Upgrade note — two GIN indexes.** Two migrations create `products_attribute_values_gin` on `products (attribute_values jsonb_path_ops)` and `product_variants_variant_attribute_values_gin` on `product_variants (variant_attribute_values jsonb_path_ops)`. Each build runs inside the migrate transaction and blocks writes to its table until the migrate run ends. To avoid that on a large catalogue, create them beforehand, under these exact names, after which the migrations do nothing:

```sql
create index concurrently if not exists "products_attribute_values_gin" on "products" using gin ("attribute_values" jsonb_path_ops);
create index concurrently if not exists "product_variants_variant_attribute_values_gin" on "product_variants" using gin ("variant_attribute_values" jsonb_path_ops);
```
