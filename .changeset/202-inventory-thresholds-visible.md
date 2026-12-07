---
"@endora-commerce/mod-inventory": minor
---

`@endora-commerce/mod-inventory`'s display-band thresholds answer a restricted administrator over the products they may see (`specs/202-product-visibility-rules/` FR-083): `perProduct` in `GET /api/v1/admin/inventory/thresholds` and in the `PATCH` answer lists the per-product thresholds of visible products only, through the same `product_visibility_rules` predicate the inventory lists already use; the global and per-category thresholds are unchanged. The platform administrator, unrestricted roles and everyone while the module is off keep today's answer. `ThresholdAdminService.read(visible)` and `patch(input, visible)` take the caller's product predicate (`NO_PRODUCT_PREDICATE` narrows nothing).
