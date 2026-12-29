---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

A consumer can withdraw from units a complaint was about (issue #905).

- Units whose complaint was settled by a replacement, a repair or a price reduction can be withdrawn from, and count towards the whole order, so delivery and the payment surcharge are given back with the last of them. Before, no unit of a live complaint could ever be withdrawn from.
- A price reduction already paid, in money or as store credit, is left out of the refund the settlement proposes: it is shared evenly over its units, and units without a reduction are taken first. The operator can change the amount up to the line's ceiling, as before (`maxRefundAmount` of the settlement form's lines).
- Units a complaint refunded in full are not offered again, and count as given back when the rest of the order is withdrawn from.
- The withdrawal form names the products in a complaint that is not settled yet and asks the customer to contact the shop. New in its availability: `underComplaintQty` and `refundedQty` of a line.
- Any other return, a company's too, counts units as before.
