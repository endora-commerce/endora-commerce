---
"@endora-commerce/mod-comparisons": patch
---

The comparison PDF embeds a product image from an `http` or `https` URL only. A `file://` URL or a server path is no longer read from the server's disk; it renders the placeholder image, as an image that could not be fetched already did.
