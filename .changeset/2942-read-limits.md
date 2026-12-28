---
'@endora-commerce/mod-carts': patch
'@endora-commerce/mod-comparisons': patch
'@endora-commerce/mod-returns': patch
---

The storefront stops waiting for the backend after 10 seconds on the cart page, its upsells and the list of the organization's carts, on product comparisons, on returns made without an account, and when a file attached to a return is opened; 30 seconds for the PDF of a comparison. The buyer then gets the page's usual error with a retry instead of a page that keeps loading. Changes the buyer makes have no limit. A storefront of your own takes over `lib/api/time-limit.ts`, `read-timeout.ts`, `cart.ts`, `comparisons.ts`, `returns.ts` and `returns-guest.ts`.
