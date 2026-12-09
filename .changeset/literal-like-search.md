---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-product-feeds": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-blog": patch
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-admin-users": patch
"@endora-commerce/mod-inventory": patch
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-assets-library": patch
"@endora-commerce/mod-newsletter": patch
---

`%` and `_` in a search text are matched as characters in the storefront catalogue listing, the quick-order product search and the admin lists of products, orders, returns, customer accounts, organizations, administrators, stock, CMS pages, blog posts and tags, newsletter subscribers, assets and taxonomy nodes. `@endora-commerce/contracts` exports `escapeLikePattern(text)`, which escapes `\`, `%` and `_` with PostgreSQL's default `\` escape so the pattern can be bound as a parameter, `$like` / `$ilike` included. `CustomerAccountAdminSearchCriteria.q` is now matched literally with or without `qFields`.
