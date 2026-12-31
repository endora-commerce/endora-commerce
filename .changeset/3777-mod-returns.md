---
"@endora-commerce/mod-returns": minor
---

The return address and who pays for sending the goods back (#3777, #3896).

- New settings, for the whole shop and per sales channel: **Return address** (`returns.return_address`, JSON, a `ReturnAddressSnapshot`; a malformed one is refused when it is saved, naming the field) and **Who pays for sending the goods back** (`returns.return_shipping_cost_bearer`: `unstated`, `customer`, `shop`; default `unstated`). For a consumer's withdrawal the setting decides; for an ordinary return the free-return window still makes it the shop's; a complaint never says it. While the setting is `unstated`, no case says who pays.
- What a case says about the cost is fixed when it is filed, in the new column `return_cases.stated_cost_bearer` (migration `Migration20261231T120000ReturnsStatedCostBearer`; no back-fill, so an older case says nothing). The recorded `returnCostBearer` follows the same rule, at filing and when a return delivery method is chosen.
- The confirmation of a withdrawal and the e-mails about an authorised return or complaint carry the new variables `returnAddress`, `costByShop` and `costByCustomer` (a guest's complaint: `returnAddress` only); the default templates use them in English and Polish. The address is left out when no goods come back or a return delivery method fetches them.

**Upgrade note.** The setting `returns.default_cost_bearer_outside_window` is removed (migration `Migration20261231T120500ReturnsRetireCostBearerOutsideWindow`). A shop that had it set to `shop` now has `returns.return_shipping_cost_bearer` set to `shop` at the same scope, and tells its customers that the shop pays; a value of `customer` is not carried over, so set the new setting to make the cost visible. Set `returns.return_address` to have the address shown. A template you edited does not get the new blocks: add `{{var returnAddress}}` inside `{{if returnAddress}}…{{/if}}`, and the cost sentences inside `{{if costByShop}}…{{/if}}` and `{{if costByCustomer}}…{{/if}}`, by hand.
