---
"@endora-commerce/mod-returns": patch
---

A customer can return, complain about or withdraw from up to 1,000 lines of one order in a single case (#943). An order converted from a large quote can hold that many lines, and `POST /api/v1/returns` and `POST /api/v1/orders/:orderId/withdrawal` refused more than 200 of them. A photo can be tied to any of those lines. A complaint without a platform order, from a customer or a guest, still takes at most 200 lines.
