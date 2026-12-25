---
"@endora-commerce/mod-catalog": minor
---

**Breaking.** A product's URL key set for a whole sales channel is now its address there. Until now the key was saved and reserved, but the store went on using the Global key, so on upgrade the address of every product with such a key changes without anyone's doing. The address used until now leads to the new one with a permanent redirect while the `seo` module is on. The upgrade guide has a read-only query that lists these products with both addresses.

- The product list, product page, search, product links, carts, comparisons, feeds, documents, `canonical` and `hreflang`, and `CatalogProductUrlKeyReadPort.effectiveKeys` answer the Channel key wherever the product has no key for the language. The sitemap of this release does so already.
- `GET /api/v1/catalog/products/resolve/:key` answers the product for its Channel key, and one redirect to it for an earlier key. It used to redirect the Channel key to the Global one.
- The product editor and `GET /api/v1/admin/catalog/products/:id/scoped-values` show the key as the channel's own, and as inherited from the channel in each language. The scope overview no longer lists it among the values that no longer apply, and the completeness check counts it.

Keys set for one language of a channel, names, descriptions and SEO values were not affected.
