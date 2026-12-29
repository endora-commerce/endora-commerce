---
"@endora-commerce/mod-carts": minor
---

A coupon that is meant for another organization or customer group leaves the cart, and `couponDroppedThisRead` says why: `wrong_organization` or `wrong_customer_group`. This happens after an operator restricts the promotion, or after the buyer moves to another group or organization or chooses another payer. Until now the code stayed on the cart and gave nothing. An approved cart returns to its approver, as for any other coupon that no longer counts (#3663).
