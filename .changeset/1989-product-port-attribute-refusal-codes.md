---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-catalog": patch
---

The documentation of `CatalogProductCommandPort` in `@endora-commerce/contracts` and the catalog module's integration page now name the codes `setCustomFieldValues` (and the admin product `PATCH` with `attributeValues`) actually refuses with: a key outside the product's attribute set is `400 ATTRIBUTE_VALUE_REJECTED`, not `400 VALIDATION_FAILED`, and a merge that drops a required attribute of the set is `400 ATTRIBUTE_VALUES_REQUIRED`. Behaviour is unchanged; a caller that matched `VALIDATION_FAILED` for an attribute outside the set never saw it and should match `ATTRIBUTE_VALUE_REJECTED` (issue #1989).
