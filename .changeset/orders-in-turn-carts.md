---
"@endora-commerce/mod-carts": minor
---

**Breaking.** Orders and quote requests made from carts at the same time are handled in the order they came. Together they use at most 60 % of the database connections of one process, so the rest of the shop stays quick meanwhile. One that waits longer than 10 seconds is refused with `409 VERSION_CONFLICT` (`details.code: 'checkout_busy'`); nothing was ordered, sent or charged, and the buyer can try again.

`CartPlacementApplyPort` has a new required method, `inTurn(place)`, which runs a placement when its turn comes. A module that only calls the port needs no change. An implementation or a test double of the port adds it: `inTurn: (place) => place()`.
