---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/admin-kit': minor
---

**Breaking.** `SeoProductMetaPort` gains the required method `readDirectivesScoped(productId, scope)`, and each row `listScopesForProduct` answers gains the required `directives` (an empty array for a scope with no page directive). An implementation or a test double of that port outside this repository no longer compiles until it has both; a caller needs no change.

A product's robots directive and canonical override, at Global, a sales channel or a channel language, saved with the product.

`@endora-commerce/contracts`:

- `SEO_PRODUCT_DIRECTIVE_FIELDS` (`robots`, `canonical`) and `SeoProductDirectiveField`, a field set of its own beside `SEO_PRODUCT_META_FIELDS`; `PRODUCT_FIELD_SCOPE_SETS` gains `seo:robots` and `seo:canonical` (Global, Channel, Channel × language, no empty override); `FieldPath` is unchanged (the two ports that answer it carry no page directive).
- `scopedValueChangesSchema.seo` (the product scoped-values save) accepts `robots` (a `SeoPageRobotsToken`) and `canonical` (a canonical cell, as written) in the scoped write encoding. A `null` (empty override) is refused `not_emptyable`, `{ inherit: true }` at Global `inherit_at_global`; at Global, *Index, follow* and `self` stand for no directive.
- `SeoProductMetaWritePort.readWithin` / `applyWithin` accept the two fields (`SeoProductWritableField`). A canonical cell with a problem, one naming the product being written, or one naming a page that does not exist is refused `422 SCOPED_VALUE_INVALID` with `details.fields[] = { field: 'seo:canonical', reason: 'invalid' }` and `details.code` `canonical_<reason>` (a `SeoCanonicalProblem`, `target_self` or `target_missing`). A row is deleted only when every column, the directives included, is empty.
- `SeoProductMetaPort.readDirectivesScoped(productId, scope)` → `SeoProductDirectivesScoped`: the two fields' scoped views (the canonical as its cell) and the canonical override's `SeoDirectiveStatus[]` on the scope's channels.
- `SeoProductMetaPort.listScopesForProduct` answers, additively, each row's `directives`.
- `SeoDirectiveStatus.pageNoindex` (optional): the page's own robots directive in force there is `noindex`, so an active canonical has no effect. The editors show such a row as not applying.

`@endora-commerce/admin-kit`:

- `CategorySelect` and `CmsPagePicker` accept the optional `invalid` and `ariaDescribedBy`, as `ProductPicker` does, so a host can tie its error to the field.

`@endora-commerce/mod-seo`:

- `GET /api/v1/admin/seo/meta/product/:entityId` answers, additively, `directives: { scoped: { robots, canonical }, status }`.
- The product editor's SEO tab has an *Indexing* group: the robots directive and the canonical page at the editor scope, where the canonical applies per channel and language, and a warning when a `noindex` page names a canonical page.
- `CanonicalTargetField`'s `onChange` reports `undefined` for an unfinished choice (a kind with no page picked, an emptied path), so a host keeps what it had rather than reading it as *Not set*.
- A refused robots directive or canonical page is shown on its own field, and the status list says when it shows saved settings while a change is staged.
- A path canonical held by a page now names that page's own address, not the path as typed: another letter case or a trailing slash no longer puts a redirecting address into the page head. The stored path is not rewritten.
- Duplicating a product does not copy the two settings.

`@endora-commerce/mod-catalog`:

- The product save writes `seo.robots` and `seo.canonical` through `seo` in its one transaction and audit entry (`seo:robots@<scope>`, `seo:canonical@<scope>` cells); `product.updated.v1` names `seo`, as for the other SEO fields. With `seo` off such a save is `503 MODULE_DISABLED`.
- The scope overview lists the two fields; `SCOPED_VALUE_INVALID` has a sentence per canonical refusal token.
