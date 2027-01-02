---
'@endora-commerce/contracts': minor
---

`RefundAnomaly` has an optional `reportedCount`: how often a report came that has neither `externalRefundId` nor `reportedAt` and says the same as one still open. Two refunds may have the same amount, so give one of the two, and a repeated notification is not counted (#4036).
