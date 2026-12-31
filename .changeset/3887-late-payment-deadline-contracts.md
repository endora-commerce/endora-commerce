---
'@endora-commerce/contracts': minor
---

`ReturnReimbursement` may carry `differenceOwed`, the part of a difference a late payment left owed to a consumer whose withdrawal was settled with nothing paid out, and the case's `ReturnReimbursementDetail` also `differencePaidAt`, the day its deadline counts from (#3887). Both are optional.
