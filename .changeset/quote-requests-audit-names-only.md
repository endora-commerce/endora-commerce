---
"@endora-commerce/mod-quote-requests": patch
---

Every audit-log entry a Quote Request Command writes now carries names and structure only:

- `quote_request.create_on_behalf` no longer records `shareValidityDays`. A quote created with a share validity names it as `changedFields: ['shareValidityDays']`, without the number of days.
- `quote_request.custom_fields.carry` records each value it could not carry by `key` and `reason` only. The custom field's `label` is no longer in the entry. The carry's receipt and the request's History still show it.
- `quote_request.change_parties` and `quote_request.fill_parties` no longer record the quote's own `organizationId` and `customerAccountId`. They record `payerOrganizationId` and `version` on both sides, and `changedFields` in the after-state: the sorted names of the parties the write changed (`customerAccountId`, `organizationId`, `payerOrganizationId`). A move of the branch or the contact is therefore named, without the ids.

No other entry changes. Entries recorded before the upgrade are not rewritten.
