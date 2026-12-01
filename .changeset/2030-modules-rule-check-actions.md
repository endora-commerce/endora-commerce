---
'@endora-commerce/mod-organizations': patch
'@endora-commerce/mod-customer-accounts': patch
'@endora-commerce/mod-catalog': patch
---

The manifests list their rule-check-only actions in the new `ruleCheckActions` (issue #2030, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2). `organizations`: `organization.merge.finalize`, `organization.personal.provision` and `organization.update`. `customer_accounts`: `customer_account.register_standalone` and `customer_account.register_social`. `catalog`: `product.bulk_update.item`, `product.duplicate`, `product.scoped_values.copy_to_channels`, `product.scopes.update` and `product.url_keys.update`. No behaviour changes; the field-rule seal now finds each action's owner from the manifest instead of from its namespace.
