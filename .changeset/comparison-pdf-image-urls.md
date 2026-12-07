---
"@endora-commerce/mod-comparisons": patch
---

The comparison PDF reads a product image from the assets library by its asset id, through `assetReadPort` (`findById`, then `openAssetBytes`), never over the network: object storage on a private network (MinIO, S3 behind a private endpoint) still prints, whatever the outbound policy. The module now declares `assets_library` as a dependency.

An image that is not the library's is embedded from an `http` or `https` URL only, fetched through `outboundFetch` from `@endora-commerce/platform/http`: a host that resolves to a loopback, private or link-local address is not contacted unless the deployment lists its network in `OUTBOUND_ALLOWED_CIDRS`. A `file://` URL or a server path is no longer read from the server's disk. Either kind of image renders the placeholder when it is over 10 MiB (`IMAGE_MAX_BYTES`), when a library asset is not PNG or JPEG, or when a fetch takes longer than 3 seconds.

`AssetByteFetcher`'s constructor takes `assets` (the library's read port) besides `timeoutMs`, `maxResponseBytes`, `allowList` and `resolve`, and `fetch(url, assetId?)` reads by the id when one is given. `ComparisonPdfRenderer` takes a fetcher factory.
