---
'@endora-commerce/mod-url-redirects': minor
'@endora-commerce/contracts': minor
---

Redirect rules now compile into a per-channel map and are answered to the storefront.

- **Compile.** Each sales channel's rules compile into two tiers: a public map holding only what an anonymous visitor may see, and a lazy set kept in Redis and never served. A rule whose entity target is restricted, missing or unavailable is lazy, and on a channel closed to anonymous visitors every rule is lazy, so that channel's public map is empty. Rule Commands, the address sources' change events, a channel's identity, lifecycle or membership change and the settings the compile reads each ask for one delayed, de-duplicated compile per channel on the BullMQ queue `url_redirects.compile`. The map's `revision` moves only when the public map changes. `url_redirects.map.compiled.v1` is emitted when either tier changes.
- **`GET /api/v1/storefront/url-redirects/map`** answers the request channel's public map with an `ETag` of `"<channelId>.<revision>"`, `Cache-Control: no-cache`, `Vary: x-sales-channel` and `304` on a matching `If-None-Match`.
- **`POST /api/v1/storefront/url-redirects/resolve`** answers the lazy set for a signed-in customer on a would-be not-found page: `{ kind: 'redirect', status, location }`, `{ kind: 'gone' }` or `{ kind: 'none' }`, always `200` with `Cache-Control: private, no-store`, and never sooner than 50 ms after the request arrived. An entity target is asked of its owner with the customer's own context. An anonymous caller, no matching rule, a target the customer may not see and a spent rate limit all answer the same `none`. The limit is 60 calls a minute with a burst of 10, kept in Redis per session and, when the storefront server is listed in `TRUSTED_PROXY_ADDRESSES` or `TRUSTED_PROXY_HOPS`, per forwarded visitor address as well.
- **`GET /api/v1/admin/url-redirects/channels`** (`url_redirects:read`) lists each channel's last compile: revision, time, rule counts, public map size, warnings and the per-channel limits in use.

`@endora-commerce/contracts` adds `UrlRedirectMapPort` (container name `urlRedirectMapPort`: `compiledFor(salesChannelId)` and `redirectSources(salesChannelId)`, both over the public map) and `urlRedirectChannelStatusSchema` / `urlRedirectChannelStatusListResponseSchema` for the channel list.
