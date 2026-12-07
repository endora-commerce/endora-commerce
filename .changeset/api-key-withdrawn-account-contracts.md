---
"@endora-commerce/contracts": minor
---

Adds two customer-account events: `CUSTOMER_ACCOUNT_BLOCKED_EVENT` (`'customer_account.blocked.v1'`) with `CustomerAccountBlockedEventV1Schema`, and `CUSTOMER_ACCOUNT_DELETED_EVENT` (`'customer_account.deleted.v1'`) with `CustomerAccountDeletedEventV1Schema`. Both carry `eventId`, `occurredAt`, `customerAccountId` and `organizationId`, the shape of `customer_account.anonymized.v1`.
