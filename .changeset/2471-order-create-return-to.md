---
"@endora-commerce/mod-orders": patch
---

The order create screen (`/orders/new`) reads its `returnTo` through the admin-kit `readReturnTo` helper instead of an inline copy of the old rule. A return address that carries a control character or whitespace now names none: the Back and Cancel links lead to Orders, and a created order opens itself. Addresses the admin builds are percent-encoded and unaffected.
