---
'@endora-commerce/mod-customer-accounts': minor
---

**`customer_accounts` declares the `customer_account` field set** (`specs/193-admin-form-extensions/` WP-E3, FR-041, FR-081, D-300.10, D-300.33).

- The manifest declares `fieldSets: [CUSTOMER_ACCOUNT_FIELD_SET]`, and the backend registers its writers with `ctx.fieldSets`: the hookable `customer_account.create`, `customer_account.update_profile` and `customer.custom_fields.update`, and, rule-check-only, the two self-registrations `customer_account.register_standalone` and `customer_account.register_social`. Both registrations now supply hook data for the field-rule check; neither becomes hookable, and a hook registered on either is refused at composition.
- `CustomerAccountCreateInput.buyerSelfService` is honoured: `customer_account.create` declares `buyerSelfService` when its caller says so (the invitation acceptance), and the manifest lists the action in `buyerSelfServiceActions`. An operator's member create is unchanged.
- The field set invites no server-enforced kind yet, so no deployment rule binds an account write today. The writers are registered so that slot hooks ride on the hookable ones and the widening, once the erasure question (#2039) is decided, changes `accepts` alone.
