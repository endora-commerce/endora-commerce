---
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-api-keys": patch
"@endora-commerce/mod-webhooks": patch
"@endora-commerce/mod-audit-logs": patch
"@endora-commerce/mod-credit-limits": patch
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-price-lists": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-megamenu": patch
"@endora-commerce/mod-blog": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-settings": patch
"@endora-commerce/mod-transactional-emails": patch
"@endora-commerce/mod-newsletter": patch
"@endora-commerce/mod-document-templates": patch
---

Permissions that open a screen with a shared customer, organization, product, category,
administrator or asset picker name, in their manifest `requires`, the read permission the picker
lists through, so the role editor on `/admin-roles` lists it as missing with a one-click add.
`rfqs:handle` adds `customers:read` and `catalog:read`; `orders:read` and `invoices:read`,
`integrations:manage` (in `api_keys` and `webhooks`) and `credit_limits:manage` add
`customers:read`; `orders:write` and `price_lists:read` add `customers:read` and `catalog:read`;
`audit_log:read` adds `admin_users:read` and `customers:read`; `catalog:write` adds `assets.read`
and `customers:read`; `megamenu.write` adds `catalog:read` and `assets.read`; `blog.write`,
`cms.write`, `cms.brand`, `settings:write`, `transactional_emails:write`, `newsletter:write` and
`document_templates:write` add `assets.read`. `orders`, `audit_logs`, `credit_limits` and `blog`
now re-declare their core catalogue codes to carry them, which adds no owner and no label. The
requirements are advisory: no route, guard or role save reads them.
