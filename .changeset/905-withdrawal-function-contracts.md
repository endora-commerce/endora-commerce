---
'@endora-commerce/contracts': minor
---

The consumer's withdrawal function (#905). New: `withdrawalAvailabilitySchema`, `submitWithdrawalRequestSchema`, `submitWithdrawalResultSchema`, `withdrawalStatementSchema` and their enums, for `GET` and `POST /api/v1/orders/:orderId/withdrawal`, and the error codes `RETURN_WITHDRAWAL_UNAVAILABLE`, `RETURN_WITHDRAWAL_CANCELLED`, `RETURN_WITHDRAWAL_SUBMISSION_ID_USED`, `RETURN_WITHDRAWAL_CUSTOMER_ONLY` and `RETURN_WITHDRAWAL_RATE_LIMITED`.

`reasonId` of a line becomes optional in `CreateOrderReturnCaseRequest`: a consumer gives no reason. Code that reads it from that type has to allow for its absence. The server still refuses a complaint, and a return that is not a withdrawal, without one (`422 VALIDATION_FAILED`, `details.code: 'reason_required'`). A case detail has an optional `withdrawalStatement`.
