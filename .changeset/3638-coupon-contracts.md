---
"@endora-commerce/contracts": minor
---

`couponDropReasonSchema` gains `usage_limit_reached`: the coupon has been used the maximum number of times. A client that words each reason needs a sentence for it, and a default for a reason it does not know.

`PromotionCodePort.resolveByCode` takes an optional second argument, `PromotionCodeBuyer` (`organizationId`, `customerAccountId`, `salesChannelId`). With it, the answer carries `refusal`: `wrong_channel`, `usage_limit_reached` or `null`. `ERROR_CODES` gains `ORDER_COUPON_REMOVED` (#3638).
