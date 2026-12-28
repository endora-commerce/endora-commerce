---
'@endora-commerce/contracts': minor
---

**Breaking.** `q` is now a protected first segment of the storefront (`PROTECTED_STOREFRONT_SEGMENTS`), because `/q/<code>` is the address a printed QR code of a file holds (#1237). A URL redirect rule whose old address is `/q` or starts with `/q/` is refused when you save it, and one you already have no longer redirects: give it another old address or delete it. A blog cannot take `q` as its URL prefix (`BLOG_RESERVED_URL_PREFIXES`); one that has it already needs another prefix. Also new: the schemas and constants of an asset's QR code and access counts (`assetQrCodeStateSchema`, `assetAccessCountsSchema`, `ASSET_QR_CODE_HEADER` and others) and the error codes `ASSET_QR_CODE_NOT_PUBLIC`, `ASSET_QR_CODE_NOT_FOUND` and `ASSET_QR_CODE_NO_SHOP_ADDRESS`.
