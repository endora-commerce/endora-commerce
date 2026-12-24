---
'@endora-commerce/mod-cms': minor
'@endora-commerce/contracts': minor
---

`GET /api/v1/cms/pages/by-channel` takes an optional `slugs`, a comma-separated list of at most 20 slugs, and then answers only the published pages that have one of them on the channel or in one of their languages. Without it the answer is unchanged. `@endora-commerce/contracts` exports `cmsPageIndexQuerySchema`, `CmsPageIndexQuery` and `CMS_PAGE_INDEX_SLUGS_MAX`.

The reference storefront's footer reads its information pages this way. The module's documentation names the seven slugs it looks for (`reklamacje`, `dostawa`, `certyfikaty`, `pomoc`, `regulamin`, `polityka-prywatnosci`, `cookies`), so an operator can publish a page there on purpose.
