---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-organizations": patch
---

`OrganizationSalesChannelOptionSchema` gains an optional `defaultCurrency: string` (issue #2001):
the channel's default currency, which a quote request raised on that channel is priced in.
`GET /api/v1/admin/organizations/:id/sales-channels` and
`GET /api/v1/admin/organizations/sales-channel-options` now send it on every option. The field
is optional only so a producer written before it (a test fixture, an overlay's mock) still
type-checks and parses; a consumer should treat its absence as "currency unknown". No route,
permission, request body or migration changes.
