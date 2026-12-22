---
'@endora-commerce/contracts': minor
---

Numbered pages for the storefront product listing (issue #2698). Additive: a listing request without `page` parses exactly as before.

- `productListQuerySchema` has an optional `page` (`productListPageSchema`: an integer from 1 to `PRODUCT_LIST_MAX_PAGE`, 25 000). A malformed, out-of-range or repeated value is refused with `must be an integer between 1 and 25000`. Beside `page` the query also refuses `cursor`, `q`, `ids` and `changedSince` (`cannot be combined with <name>`), any `sort` other than `relevance` or `-createdAt` and any `minPrice` or `maxPrice` (`is available with the default ordering only`), each on path `page`. It refuses a `limit` above `PRODUCT_LIST_PAGE_MAX_LIMIT`, 96, on path `limit` (`must be at most 96 with page`). Without `page`, `limit` still accepts 1 to 200. `productListPageRefusals(query)` returns the same refusals as `{ path, issue }` objects, for a route that parses the query by hand.
- `productListPageInfoSchema` (`ProductListPageInfo`: `page`, `pageSize`) is the `pageInfo` member a listing answer carries when the request asked for a page.
- `productCountResponseSchema` (`ProductCountResponse`: `totalItems`, a non-negative integer or `null` when the count could not be computed in time) is the answer of the product count read.
- `listing-pages` holds the rules a storefront uses to number its listings: `isDefaultListingOrder`, `isNumberedListing`, `isCanonicalListingState`, `LISTING_DEFAULT_PAGE_SIZE` (24), `readListingPageParam` (it reads `?page=` and returns `ListingPageParam`, which is one of absent, a page, one redirect with its query and whether it is permanent, or not found), and `listingPageLinks(current, total)`, the page numbers the pagination control links. `ListingPageQuery` is the part of `URLSearchParams` these functions use, and a `URLSearchParams` satisfies it. The shared vectors are at `@endora-commerce/contracts/listing-pages.vectors`.
- `ListingPageParamKind` is marked `@extensible`. When a consumer receives a kind it does not know, it answers the request as not found.
