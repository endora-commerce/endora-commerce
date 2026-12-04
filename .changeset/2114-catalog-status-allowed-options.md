---
'@endora-commerce/mod-catalog': patch
---

**The product editor's *Status* offers only the values a field rule allows** (issue #2114, a follow-up of `specs/193-admin-form-extensions/` WP-P3).

- When a deployment narrows the product `status` (`validation.options` on `product.status`, served on the effective form `product.edit`), the *Availability* section's *Status* select lists only the allowed values, at Global, Channel and Channel × language alike. The value the field holds stays in the list while it is selected, so a status stored before the rule is shown as it is; once another value is picked, the refused one is no longer offered. With no rule the select is unchanged. A refused status the server still answers with `422 FIELD_RULE_VIOLATION` is shown at the field, as before.
