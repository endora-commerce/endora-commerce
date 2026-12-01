// The customer-account field set and the customer page's admin form —
// `specs/193-admin-form-extensions/` WP-E3 (FR-001, FR-080, FR-083;
// `contracts/form-field-declaration.md` §2).
//
// The field set is `customer_accounts`' (it owns the `CustomerAccount` row);
// the form is `customers`' (it owns the screen that renders it), which depends
// on the field set's owner (FR-083). The keys are the account's admin write
// contract, field by field: the member create (`adminDirectMemberToRoleRequestSchema`)
// and the member profile edit (`adminPatchMemberProfileRequestSchema`), which
// `customer_accounts`' tests hold this declaration to (`expectFieldSetMatchesSchemas`).
// The password is not a field (nothing shows or tightens it), and custom-field
// values are operator-defined fields, a mechanism of their own (D0).
//
// Field-set and form ids are frozen identities; keys and section keys are
// stable; `accepts` may widen (contract-surface rows, §5).

import { defineAdminForm, defineFieldSet } from './admin-forms.js';

/**
 * What the profile fields invite: the presentation kinds, plus `validation`
 * and `writePermission` (`specs/193-admin-form-extensions/` T128, D-300.54).
 * Every writer of the e-mail and both names projects them (`contracts/field-rules.md`
 * §2), except `customer_account.anonymized`, the retention sweep's erasure,
 * which `customer_accounts` declares an erasure. Under constitution 4.7.0 XV
 * no narrowed rule refuses it, and it stays a Command Bus write. `requiredWhen`
 * is not invited: core already requires all three fields.
 */
const PROFILE_ACCEPTS = ['label', 'help', 'placeholder', 'position', 'behaviour', 'validation', 'writePermission'] as const;

/** The customer-account field set (owner: `customer_accounts`). */
export const CUSTOMER_ACCOUNT_FIELD_SET = defineFieldSet({
  id: 'customer_account',
  ownerModuleId: 'customer_accounts',
  fields: [
    // Folded to lower case by the owner. The write contract bounds it as an
    // e-mail address and no further.
    { key: 'email', type: 'string', required: true, accepts: PROFILE_ACCEPTS },
    { key: 'firstName', type: 'string', required: true, bounds: { minLength: 1, maxLength: 120 }, accepts: PROFILE_ACCEPTS },
    { key: 'lastName', type: 'string', required: true, bounds: { minLength: 1, maxLength: 120 }, accepts: PROFILE_ACCEPTS },
  ],
});

/**
 * The admin form `customers` renders: the customer page's one Save
 * (`CustomerDetail`). The page edits none of the profile — the organization's
 * member dialog does — so its one section, `details`, shows no core field. It
 * is where a slot field lands, saved with the page's custom fields in one
 * request (`extensions` on `PATCH …/customers/:id/custom-fields`, FR-016); the
 * page shows the section only while a slot is in it.
 *
 * The id is `customer_account.edit`, not the `customer.edit` FR-080 names: a
 * form id is `<fieldSetId>.<form>` (`AdminFormDeclarationSchema`), and the set
 * is `customer_account` (D-300.53).
 */
export const CUSTOMER_ACCOUNT_FORMS = {
  edit: defineAdminForm({
    id: 'customer_account.edit',
    fieldSet: 'customer_account',
    mode: 'edit',
    sections: [{ key: 'details', keys: [] }],
  }),
} as const;
