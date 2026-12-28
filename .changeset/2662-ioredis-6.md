---
'@endora-commerce/mod-assets-library': minor
'@endora-commerce/mod-auth': minor
'@endora-commerce/mod-blog': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-cms': minor
'@endora-commerce/mod-crm': minor
'@endora-commerce/mod-custom-fields': minor
'@endora-commerce/mod-customer-notifications': minor
'@endora-commerce/mod-customers': minor
'@endora-commerce/mod-dictionaries': minor
'@endora-commerce/mod-forms': minor
'@endora-commerce/mod-google-analytics': minor
'@endora-commerce/mod-google-tag-manager': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-megamenu': minor
'@endora-commerce/mod-mfa': minor
'@endora-commerce/mod-newsletter': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-organizations': minor
'@endora-commerce/mod-price-lists': minor
'@endora-commerce/mod-product-feeds': minor
'@endora-commerce/mod-product-reviews': minor
'@endora-commerce/mod-product-visibility-rules': minor
'@endora-commerce/mod-projects': minor
'@endora-commerce/mod-pwa': minor
'@endora-commerce/mod-quick-order': minor
'@endora-commerce/mod-quote-requests': minor
'@endora-commerce/mod-related-payers': minor
'@endora-commerce/mod-returns': minor
'@endora-commerce/mod-search': minor
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-settings': minor
'@endora-commerce/mod-tasks': minor
'@endora-commerce/mod-url-redirects': minor
'@endora-commerce/mod-webhooks': minor
'@endora-commerce/platform': minor
'@endora-commerce/test-kit': minor
---

**Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

- **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
- **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
- **Keep-alive.** TCP keep-alive is on, after 30 s.
