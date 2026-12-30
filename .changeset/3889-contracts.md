---
'@endora-commerce/contracts': minor
---

**Breaking.** `OrderReturnContextPort` has a new required method, `ordersWithoutPayment(orderIds)`: of these orders, the ones with no recorded payment that no credit limit stands for, read together. An overlay with its own implementation of the port adds it (issue #3889). `ReturnCaseSummary.nothingOwed` is set on every open case of such an order, not only on a consumer's withdrawal.
