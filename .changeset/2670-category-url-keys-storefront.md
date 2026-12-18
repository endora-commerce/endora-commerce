---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-megamenu': minor
'@endora-commerce/cms-components': minor
---

Issue #2670 — the storefront serves and links every category on its effective URL key at the request's sales channel and language.

- **`@endora-commerce/mod-catalog`**: new public route `GET /api/v1/catalog/categories/resolve/<key>` (optional `?channel=` and `?language=`). It answers `{ kind: 'category', categoryId, key, globalKey, paths: { canonical, alternates, xDefault } }` for the effective key; a `308` redirect for another current key of the category at that channel and language, a case variant of one, or a spelling the upgrade respelled; a `307` redirect for the effective key of another channel language; and `404 CATEGORY_NOT_FOUND` for a key of no reachable category (inactive, under an inactive ancestor, deleted or unknown). `?channel=` naming another channel than the one the request resolved answers `400 VALIDATION_FAILED`; a `?language=` the channel does not offer answers in the channel's default language. The route is a wildcard so a key of up to 160 characters reaches it. `GET /api/v1/catalog/categories` nodes and the product detail's `categories[]` carry `urlKey` (the effective key) and `path` (`/c/<key>`, before the language prefix); `slug` stays the Global key, which `filter[category]` keeps narrowing by.
- **`@endora-commerce/contracts`**: `CategoryNode` / `categoryNodeSchema` and `productDetailSchema.categories[]` gain the required `urlKey` and `path`. An integrator that builds `CategoryNode` values itself (a theme's fixtures, a mock) adds both; one that reads them needs nothing.
- **`@endora-commerce/mod-seo`**: the sitemap lists each member category once per channel language on its effective key there, through `catalogCategoryReadPort.effectiveUrlKeys`. `category.url_keys.updated.v1` and `category.updated.v1` mark every sitemap stale.
- **`@endora-commerce/mod-megamenu`**: category links and category trees link each category on its effective key at the menu's channel and language. `category.created.v1`, `category.updated.v1`, `category.deleted.v1` and `category.url_keys.updated.v1` drop every cached menu and post the storefront revalidation. The `categories` member of `MegamenuCrossModulePorts` now also picks `effectiveUrlKeys`.
- **`@endora-commerce/cms-components`**: the category list and grid blocks link each category on the tree's `path`, and on its Global key when the tree has none. `CmsCategoryNode` and `CatalogCategoryItem` gain an optional `path`; `filterCategories` and `flattenCategories` carry it. Selection by stored Global keys is unchanged.
