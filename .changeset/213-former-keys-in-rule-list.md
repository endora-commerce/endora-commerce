---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-blog': patch
---

The URL redirects rule list shows the former keys products and blog keep, read-only.

- **`GET /api/v1/admin/url-redirects/rules?origin=product`** and **`?origin=blog`** list the former keys `catalog` and `blog` keep, read through their address sources' `formerAddresses`. Each comes as a rule row: `origin` `product` or `blog`, `matchType: 'exact'`, `applies: 'if_not_found'`, `statusCode: 308`, an entity `target`, `tier: 'none'`, `health: 'kept_by_owner'`, `createdAt` and `updatedAt` from when the owner recorded the key, and a stable `id` that is no rule's, so `GET`, `PATCH` and `DELETE /rules/:id` answer `404`. The other filters apply; the rows come in the owners' order.
- `@endora-commerce/contracts`: `URL_REDIRECT_LISTED_ORIGINS`, `urlRedirectListedOriginSchema` and `UrlRedirectListedOrigin` (the stored origins plus `product` and `blog`, marked `@extensible`: show an unknown value read-only) type a listed row's `origin`, the list query's `origin` filter, the CSV row's export-only `origin` and `UrlRedirectExportFilter.origin`; `URL_REDIRECT_ORIGINS` is unchanged. `URL_REDIRECT_HEALTH` gains `kept_by_owner`, and `UrlRedirectHealth` types it, marked `@extensible` (show an unknown value as neither in force nor a problem). `FormerAddress` gains `createdAt` (ISO 8601), which an address source's `formerAddresses` fills.
- `catalog`'s product source and `blog`'s post and category sources fill `createdAt` on each former key.
