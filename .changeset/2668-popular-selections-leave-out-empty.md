---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-filter-landing-pages': minor
---

"Popular selections" leaves out the filter landing pages that list no product. `GET /api/v1/storefront/filter-landing-pages/categories/:categoryId` gives each landing page an optional `hasProducts`, taken from the record the module already keeps of its empty pages: `false` leaves the page out of a list of links, absent means not known. All pages stay in the answer, because the redirect from a filtered address needs them.
