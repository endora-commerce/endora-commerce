---
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: the admin list filters by payer, contact and currency** (`specs/199-quote-request-parties/`, T033).

`GET /api/v1/admin/quote-requests` applies `payerOrganizationId` (an empty payer never matches), `customerAccountId` and `currency`, and each row carries `payerOrganizationId`, `payerName` (`null` = payer not set) and `contactDisplayName`. The payer is named even when another sales representative governs it; the list's visibility is unchanged.
