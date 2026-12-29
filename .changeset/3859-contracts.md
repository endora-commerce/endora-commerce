---
'@endora-commerce/contracts': minor
---

The sum of a return's settlement before it is made (issue #3859).

- `settlementPreviewSchema`, `settlementMissingSchema` and `settlementMissingCodeSchema`: the answer of the new `POST /api/v1/admin/returns/:id/settlement/preview`, which takes the settlement's own body and writes nothing.
- `paymentMethodKind`, optional, in `OrderReturnContext`: the kind of the payment method as the order stored it. Without it the preview tells who pays a refund out by the payment method as it is now.
