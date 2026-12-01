---
'@endora-commerce/contracts': minor
---

**`CUSTOMER_ACCOUNT_FIELD_SET`'s profile fields invite `validation` and `writePermission`** (`specs/193-admin-form-extensions/` T128; D-300.54). Additive only: `accepts` widens.

- `email`, `firstName` and `lastName` accept `validation` and `writePermission` beside their presentation kinds, so a deployment may narrow them or guard them with a permission. `requiredWhen` is not invited, because core already requires all three. Keys, types, bounds and the form `customer_account.edit` are unchanged.
