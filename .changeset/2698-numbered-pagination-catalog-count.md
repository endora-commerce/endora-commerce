---
'@endora-commerce/mod-catalog': minor
---

New storefront read `GET /api/v1/catalog/product-count` (issue #2698): how many products a listing holds for the caller, so a storefront can number its listing pages. It reads the listing's `filter[category]` and `filter[attr.<key>]` and refuses an attribute that is not filterable with `400 FILTER_NOT_ALLOWED`, as the listing does. It answers `productCountResponseSchema` from `@endora-commerce/contracts`: `{ totalItems }`, the number of products the caller may see in the active Sales Channel and language. `totalItems` is `null` when the count does not finish within its 5-second statement time limit.

A count is kept in Redis for five minutes per listing, Sales Channel, language and audience. The audience is a guest, a signed-in buyer, or an organization that an allow-list in the channel names. A count that reached the time limit is remembered as unknown for one minute. Concurrent requests for a count that is not cached share one computation in each process. Without Redis, or when Redis fails, every request computes its count. The answer for a signed-in caller carries `Cache-Control: private, no-store`.
