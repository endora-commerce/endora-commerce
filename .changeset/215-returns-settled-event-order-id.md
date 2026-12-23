---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

`return.refund.settled.v1` gains `orderId: string | null`, the settled case's order (`null` for a case without a platform order). The event name and its payload are now published as `RETURN_REFUND_SETTLED_EVENT` and `ReturnRefundSettledEventV1` (with `ReturnRefundSettledEventV1Schema`). Additive: every field it carried before is unchanged.
