---
"@endora-commerce/mod-orders": patch
---

Order placement refuses an approved basket whose lines or payer differ from those approved, with the existing `409 ORDER_CART_APPROVAL_REQUIRED`; the comparison runs on the placement transaction.
