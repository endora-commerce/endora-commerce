---
"@endora-commerce/mod-mfa": patch
"@endora-commerce/mod-product-feeds": patch
"@endora-commerce/mod-product-reviews": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-related-payers": patch
"@endora-commerce/mod-returns": patch
---

Links to the shop follow the platform's one rule for its address. A *Storefront URL* that is not a usable `http(s)` address no longer makes a broken link in quote requests, review requests and product feeds: `STOREFRONT_BASE_URL` is used, and the log names the channel.
