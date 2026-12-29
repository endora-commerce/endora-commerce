---
"@endora-commerce/contracts": minor
---

New `ORDER_LINE_ITEMS_MAX` (1,000): the most lines one order can hold, now that a quote request of up to 1,000 lines becomes one order (#943). A request that names lines of one platform order takes that many: `createOrderReturnCaseRequestSchema` (the order branch of `createReturnCaseRequestSchema`) accepts up to 1,000 `lines` and an attachment `line` index up to 999, and `submitWithdrawalRequestSchema` accepts up to 1,000 `lines`. Each was 200 (`REQUEST_LINE_ITEMS_MAX`); one line more is still `400 VALIDATION_FAILED`. A complaint without a platform order (`createOffPlatformComplaintRequestSchema`, `createGuestComplaintRequestSchema`, `guestTrackingAttachmentFieldsSchema`) keeps 200.
