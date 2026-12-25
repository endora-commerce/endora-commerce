---
"@endora-commerce/mod-seo": minor
"@endora-commerce/contracts": minor
---

**Breaking.** On an instance with the SEO module on, a category or catalogue listing with two or more filters is no longer indexed: such listings leave search results. To keep them, set *Do not index filtered listings* to *Never* for the sales channel.

Filtered listings can be kept out of search. The new setting *Do not index filtered listings* (`seo.noindex_filtered_listings`, per sales channel, *Two or more filters* by default) makes a category or catalogue listing with two or more filters `noindex, follow`, with no canonical link and no language alternates; *Never* keeps the earlier behaviour. `GET /api/v1/storefront/seo/robots-policy` answers the rule in the optional member `listings`, and `@endora-commerce/contracts` adds its schema, `listingFilterCount`, `listingHasQuery`, `listingIsNoindex` and the shared vectors `seo-listing-robots.vectors`. In the reference storefront `/catalog?q=…` is `noindex, follow` on every instance, with no setting; the search page `/search` is a separate change. Filter landing pages stay indexable. See the 0.117.0 upgrade page.
