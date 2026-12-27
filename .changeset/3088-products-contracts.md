---
'@endora-commerce/contracts': minor
---

`productDetailQuerySchema` takes `formerSlug: 'accept'` and `adminProductListFiltersSchema` takes `slugs` (at most `ADMIN_PRODUCT_SLUGS_MAX`). New `productHasSlug` matches a stored slug to a product by its Global key or by one in `formerSlugs`.
