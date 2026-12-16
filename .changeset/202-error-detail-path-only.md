---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
---

An error envelope's detail entry may carry its `path` alone: `issue` is optional in `errorDetailSchema` (`@endora-commerce/contracts`) and in `HttpError`'s `details` array arm (`@endora-commerce/platform`). A refusal that must name only where a line is — `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` (`specs/202-product-visibility-rules/`) — no longer needs a cast to leave the explanation out. Every envelope valid before is valid after; a reader of `details[i].issue` now sees `string | undefined`. The storefront's refusal hint names a path-only entry by its path alone.
