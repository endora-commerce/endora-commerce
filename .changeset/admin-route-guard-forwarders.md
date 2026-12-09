---
"@endora-commerce/mod-admin-actions": patch
"@endora-commerce/mod-admin-users": patch
"@endora-commerce/mod-api-keys": patch
"@endora-commerce/mod-assets-library": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/mod-customers": patch
"@endora-commerce/mod-mfa": patch
"@endora-commerce/mod-newsletter": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-price-lists": patch
"@endora-commerce/mod-product-feeds": patch
"@endora-commerce/mod-pwa": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-search": patch
"@endora-commerce/mod-transactional-emails": patch
---

The module hands its admin routes `deferRequireAdmin(() => cradle.requireAdmin)` (and `deferRequireAdminAny` where it uses the any-of guard) instead of a bare forwarding closure, so every admin route it registers carries a marked admin guard and passes the platform's registration check. Behaviour is unchanged. `admin_users` also declares `config: { adminGuard: 'none' }` on `POST /api/v1/admin/impersonation/end`, which authenticates the request from its cookies.
