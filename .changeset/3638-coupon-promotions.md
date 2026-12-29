---
"@endora-commerce/mod-promotions": minor
---

`promotionCodePort.resolveByCode(code, buyer)` says whether the buyer's sales channel offers the promotion and whether a usage limit is used up. A coupon whose limit is counted for the coupon itself, or shared by its batch, leaves the cart once it is used up; until now only the order was refused. `409 PROMOTION_USAGE_LIMIT_REACHED` names a code kept on the promotion itself as it names any other coupon (#3638).
