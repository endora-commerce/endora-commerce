---
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-promotions": patch
---

A customer who has used up a promotion's limit per customer can order again, at the price without the promotion. Until now every further order was refused with `409 PROMOTION_USAGE_LIMIT_REACHED` while the promotion ran, also an order placed by an operator, over the order API or in one click.

An order that loses the last use of a promotion without a coupon to another order is still refused once. The refusal now carries what the order costs without the promotion, in `details.total` (a decimal string) and `details.currency`; placed again, the order goes through at that total.
