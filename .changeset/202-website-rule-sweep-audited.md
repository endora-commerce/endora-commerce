---
"@endora-commerce/mod-product-visibility-rules": minor
"@endora-commerce/contracts": minor
---

`@endora-commerce/mod-product-visibility-rules` removes the website-rule attachment and admissions rows of a deleted sales channel through one Command with one audit entry (`specs/202-product-visibility-rules/` FR-070): `product_visibility.website_rule.sweep_deleted_channels`, recorded with no administrator, its `stateBefore` naming the swept channels, their rules and rule versions and the number of admissions removed. The sweep runs on `sales_channels.lifecycle_changed` and at the start of the hourly reconcile, as before; a sweep that removes nothing records nothing. `WebsiteRuleService.sweepDeletedChannels()` now runs on the Command Bus, so a caller needs a tenant context — the lifecycle subscriber and the reconcile worker already open a system scope; a direct caller wraps it in `enterSystemScope`. `@endora-commerce/contracts`: `PRODUCT_VISIBILITY_AUDIT_ACTIONS.WEBSITE_RULE_SWEEP_DELETED_CHANNELS` is added.
