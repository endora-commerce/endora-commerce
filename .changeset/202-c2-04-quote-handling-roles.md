---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-product-visibility-rules": patch
---

`productVisibilityOverviewResponseSchema`: each role gains `handlesQuoteRequests: boolean` — the role holds `rfqs:handle` (`PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSION`) as the platform resolves a permission, the code itself or the wildcard `*` (`specs/202-product-visibility-rules/` FR-024). Additive: a reader of the overview may ignore it. `@endora-commerce/mod-product-visibility-rules`: the configuration overview reports it, and removing a role's mapping asks first only for a role that handles quote requests, in definite words ("This role handles quote requests. Until it is mapped again it will see no products."); removing any other role's mapping applies at once.
