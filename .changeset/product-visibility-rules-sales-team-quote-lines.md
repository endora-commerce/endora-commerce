---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-catalog": minor
"@endora-commerce/mod-carts": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-quote-requests": minor
"@endora-commerce/mod-product-visibility-rules": minor
---

The sales team's purchase paths of the product visibility rules (`product-visibility-rules`): a product that a sales channel's website rule alone leaves out of the channel stays purchasable through an accepted quote and the administrator's order paths, judged as if it were on the channel. Its publication window, its audience and its channel status still apply; a status set for one language of the channel does not count. Nothing changes while `product_visibility_rules` is off, or for a channel no rule governs.

- `@endora-commerce/contracts`: `ProductAvailabilityScope` gains the optional `admitRuleExcluded?: true`. `CartWritePort.addItems` options gain `admitRuleExcluded?: true`, and `CreateForCustomerOptions` gains `admitRuleExcluded?: true`. All additive.
- `@endora-commerce/mod-catalog`: `catalogProductAvailabilityPort.filterAvailable` with `admitRuleExcluded` also answers the products that `productRuleGovernancePort.excludedOnlyByRule` names for that channel. Those products are re-judged without the membership clause, with the channel status (the channel cell, else the global status) in place of the per-language one. Without the flag, the answer is unchanged.
- `@endora-commerce/mod-product-visibility-rules`: `productRuleGovernancePort.excludedOnlyByRule` now reads each product's stored channel status through `catalogProductReadPort.listChannelStatuses`. A product whose stored channel status is `inactive` stays `false`. A product with an `active` stored status, or with none, can answer `true`.
- `@endora-commerce/mod-carts`: the cart view (`GET /api/v1/cart`) and submit-for-approval keep a line seeded from an accepted quote whose product only the rule leaves out, while the line is bound to the basket's own source quote. The line reads available and is judged on its minimums, and its `productSlug` is `null`, because the product page still answers 404. `addItems` passes `admitRuleExcluded` to its availability read.
- `@endora-commerce/mod-orders`: placement and the checkout total preview keep such a line when it is bound to the basket's source quote, and only once that quote vouches for the basket. The quote is now vouched before the basket's products are read. Admin order create accepts such a product, and so do the admin preview (`POST /api/v1/admin/orders/preview`) and the admin clone to a quote request. The option stays internal to placement: `OrderPlaceOptions`, `OrderPlacementPort` and `orderCommandPort.place` do not carry it.
- `@endora-commerce/mod-quote-requests`: `createForCustomer` honours `CreateForCustomerOptions.admitRuleExcluded` on its create path only. It is never read from `minimums: 'warn'`.

The buyer's own add, listings, search, the product page, `POST /api/v1/cart/from-quote-request/:id`, the one-click buy and the API order intake answer as before.
