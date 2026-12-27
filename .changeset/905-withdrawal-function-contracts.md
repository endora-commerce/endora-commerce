---
'@endora-commerce/contracts': minor
---

The consumer's withdrawal function (#905). New: `withdrawalAvailabilitySchema`, `submitWithdrawalRequestSchema`, `submitWithdrawalResultSchema`, `withdrawalStatementSchema` and their enums, for `GET` and `POST /api/v1/orders/:orderId/withdrawal`, and the error codes `RETURN_WITHDRAWAL_UNAVAILABLE` and `RETURN_WITHDRAWAL_CANCELLED`.

A line of a return against an order may leave out `reasonId`: a consumer gives no reason. The server still refuses a complaint, and a return that is not a withdrawal, without one (`422 VALIDATION_FAILED`, `details.code: 'reason_required'`). A case detail has an optional `withdrawalStatement`.
