---
'@endora-commerce/mod-catalog': patch
---

The *URL keys and redirects* page describes how the reference storefront answers a product address without a language prefix on a channel whose default language carries one, such as the `x-default` address `/p/<key>`: it asks `GET /api/v1/catalog/products/resolve/:key` in the language the visitor is about to be sent to, and when the answer is a redirect with `permanent: true` it sends the visitor straight to the product's address with one `308`, instead of a language redirect followed by the product's own redirect. Nothing the package emits besides that page changes.
