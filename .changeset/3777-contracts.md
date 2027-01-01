---
"@endora-commerce/contracts": minor
---

How the goods of a return travel back (#3777, #3896). New: `returnShippingSchema` / `ReturnShipping` (`address?: ReturnAddressSnapshot; costBearer?: 'shop' | 'customer'`), and `RETURN_SHIPPING_COST_SETTINGS`, `returnShippingCostSettingSchema` and `ReturnShippingCostSetting` (`'unstated' | 'customer' | 'shop'`). `returnCaseDetailSchema` and `guestCaseViewSchema` gain an optional `returnShipping`, filled in the customer's and the guest's view only; `withdrawalAvailabilitySchema` gains an optional `returnCostBearer`. All three are optional, so an older producer still parses.
