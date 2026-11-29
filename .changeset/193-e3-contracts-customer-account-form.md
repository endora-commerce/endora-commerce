---
'@endora-commerce/contracts': minor
---

**The customer-account form is declared** (`specs/193-admin-form-extensions/` WP-E3, FR-001, FR-013, FR-015, FR-080, FR-083). Additive only.

- `CUSTOMER_ACCOUNT_FIELD_SET` (`customer_account`, owner `customer_accounts`) declares the account profile of the admin write contract: `email`, `firstName` and `lastName`. Every field invites presentation kinds only (`label`, `help`, `placeholder`, `position`, `behaviour`): the retention sweep's erasure writes all three, and an erasure must stay unrefusable (D-300.32), so no field may invite `validation`, `requiredWhen` or `writePermission` yet.
- `CUSTOMER_ACCOUNT_FORMS.edit` (`customer_account.edit`, section `details`), the customer page's form, declared by `customers` (FR-083). Its section shows no core field: the page edits none of the profile. It is the anchor a module's slot field lands at.
- `adminCustomerDetailSchema` gains an optional `extensions` member: the slot values of the modules `?extensions=` names on `GET /api/v1/admin/customers/:id`, as the organization detail carries them.
- `adminPatchMemberProfileRequestSchema` gains an optional `extensions` member, forwarded to `customer_account.update_profile`. The body still needs one of `firstName`, `lastName` or `email`.
- `ERROR_CODES.CUSTOM_FIELD_KEY_RESERVED` and `ERROR_CODES.CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN` (D-300.56): a new customer field keyed `extensions` is refused, and the customer page's custom-field write refuses slot values while a stored customer field is keyed `extensions`.
- `ENTITY_EXTENSIONS_INPUT_KEY` (`'extensions'`): the body key an adopting host's write carries slot values under, and the key a new customer field may not take (D-300.56).
- `adminDirectMemberToRoleRequestSchema` (the member create body) gains an optional `extensions` member (T139).
