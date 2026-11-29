---
'@endora-commerce/mod-customers': minor
---

**The customer page renders the declared form `customer_account.edit`** (`specs/193-admin-form-extensions/` WP-E3, FR-013, FR-015, FR-016, FR-080, FR-083).

- The manifest declares `adminForms: [CUSTOMER_ACCOUNT_FORMS.edit]`, over `customer_accounts`' field set.
- A module may add a slot field to the page; it is shown in an *Additional details* section, beside the custom fields, while a slot is present. Its value is saved by the page's one Save, in the custom-field request the page already makes: `PATCH /api/v1/admin/customers/:id/custom-fields` accepts `extensions`, per module id, beside the custom-field values, and hands it to `customer.custom_fields.update` unchanged. `extensions` is read as the slot envelope only when its value is an object, which no customer custom-field value can be; any other value is the custom field it names, as before. A key no present hook module claims is answered `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
- `GET /api/v1/admin/customers/:id` accepts `?extensions=<moduleId>[,…]` and answers `extensions`, holding the requested modules that serve the customer on admin reads. The page asks only for the modules whose slots it renders. Without the parameter the detail is unchanged.
- With no slot module present, the page is unchanged.

**Breaking change** on `PATCH /api/v1/admin/customers/:id/custom-fields` (D-300.56). What `extensions` means is decided by the customer field definitions, no longer by the value's type. With no customer field keyed `extensions`, the key is always the slot envelope, and a value the envelope refuses, a non-object included, answers `422 VALIDATION_FAILED` naming `extensions…`, where a non-object used to be read as a custom field of that key. With a stored customer field keyed `extensions`, the key keeps meaning that field, and slot values sent under it answer `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN` (`details.key`; sentence in `en` and `pl`). Nothing is written on either refusal. **Upgrade note:** to use slots on the customer page, retire a customer field keyed `extensions` (see `@endora-commerce/mod-custom-fields` and *Upgrading an instance*).
