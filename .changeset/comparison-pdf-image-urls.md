---
"@endora-commerce/mod-comparisons": patch
---

The comparison PDF embeds a product image from an `http` or `https` URL only. A `file://` URL or a server path is no longer read from the server's disk; it renders the placeholder image, as an image that could not be fetched already did.

An `http(s)` image is fetched through `outboundFetch` from `@endora-commerce/platform/http`: a host that resolves to a loopback, private or link-local address is not contacted unless the deployment lists its network in `OUTBOUND_ALLOWED_CIDRS`, and an answer over the guard's 1 MiB limit or slower than 3 seconds renders the placeholder. `AssetByteFetcher`'s constructor takes `timeoutMs`, `maxResponseBytes`, `allowList` and `resolve`.
