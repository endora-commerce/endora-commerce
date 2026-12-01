import {
  CUSTOMER_ACCOUNT_FIELD_SET,
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS,
  type CustomerAccountCreateHookData,
  type CustomerAccountUpdateHookData,
  type FieldKeyOf,
} from '@endora-commerce/contracts';
import type { FieldSetRegistration } from '@endora-commerce/platform/kernel';
import {
  CUSTOMER_ACCOUNT_REGISTER_SOCIAL_RULE_CHECK,
  CUSTOMER_ACCOUNT_REGISTER_STANDALONE_RULE_CHECK,
  type CustomerAccountRegistrationHookData,
} from '../commands/customer-account-registration.rule-check.js';

/**
 * The writers of the customer-account field set (`specs/193-admin-form-extensions/`
 * WP-E3, FR-041, FR-081; `contracts/field-rules.md` §2) — every Command that
 * changes a field of `CUSTOMER_ACCOUNT_FIELD_SET` and can be held to a rule,
 * with a pure projection from its hook data to the field values. The platform's
 * field-rule check runs first in each writer's `beforeCommit` phase over that
 * projection, so a rule binds the admin, the integration port and a worker
 * alike.
 *
 * `customer_account.anonymized`, the retention sweep's scrub, writes every
 * field of the set and is **not** a writer: it is declared an erasure
 * (T128, D-300.54). Under constitution 4.7.0 XV no narrowed validation,
 * `requiredWhen` or `writePermission` refuses an erasure the owning module
 * declares; it stays a Command Bus write, audited. That is what lets the set
 * invite `validation` and `writePermission`. Which Command is a writer, an
 * erasure, ledgered or no write of the set is held, derived from the sources,
 * by `customer-account-field-set.writers.test.ts` (D-300.49).
 *
 * The two self-registrations are writers too (D-300.33): rule-check-only,
 * skipped as buyer self-service when the storefront declares it, bound when a
 * system caller does not (D-300.10 as amended by D-300.31).
 */

type CustomerAccountFieldKey = FieldKeyOf<typeof CUSTOMER_ACCOUNT_FIELD_SET>;

/** Every write here writes the whole profile, or a part of it. */
const PROFILE_WRITES = ['email', 'firstName', 'lastName'] as const satisfies readonly CustomerAccountFieldKey[];

/** The profile values of an account, whichever shape carries them. */
function profileOf(account: { readonly email: string; readonly firstName: string; readonly lastName: string }): Record<CustomerAccountFieldKey, unknown> {
  return { email: account.email, firstName: account.firstName, lastName: account.lastName };
}

/** The names of what changed that this writer writes (`changedFields` names columns outside the set too). */
function changedOf(changedFields: readonly string[], writes: readonly string[]): string[] {
  return changedFields.filter((field) => writes.includes(field));
}

/** A registration's projection: the profile it wrote, with no before-state. */
const registrationProjection = (data: unknown) => ({
  before: null,
  after: profileOf((data as CustomerAccountRegistrationHookData).customerAccount),
});

/** What `registerModule` hands `ctx.fieldSets`. */
export const customerAccountFieldSetRegistration: FieldSetRegistration = {
  set: CUSTOMER_ACCOUNT_FIELD_SET,
  writers: [
    {
      // The admin member create, the invitation acceptance (buyer self-service
      // when its caller says so, D-300.10) and the child of
      // `organization.register`, which inherits its root's flag.
      on: CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.create,
      mode: 'create',
      writes: PROFILE_WRITES,
      project: (data) => ({ before: null, after: profileOf((data as CustomerAccountCreateHookData).customerAccount) }),
    },
    {
      on: CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.updateProfile,
      mode: 'update',
      writes: PROFILE_WRITES,
      project: (data) => {
        const { customerAccount, changedFields } = data as CustomerAccountUpdateHookData;
        return { after: profileOf(customerAccount), changed: changedOf(changedFields, PROFILE_WRITES) };
      },
    },
    {
      // Writes the custom-field bag only, which is not a field of the set: no
      // field is held here, and a slot module may still ride on the action —
      // the customer page's one Save sends its slots with this write.
      on: CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.customFieldsUpdate,
      mode: 'update',
      writes: [],
      project: () => ({ after: {}, changed: [] }),
    },
    {
      on: CUSTOMER_ACCOUNT_REGISTER_STANDALONE_RULE_CHECK,
      ruleCheckOnly: true,
      mode: 'create',
      writes: PROFILE_WRITES,
      project: registrationProjection,
    },
    {
      on: CUSTOMER_ACCOUNT_REGISTER_SOCIAL_RULE_CHECK,
      ruleCheckOnly: true,
      mode: 'create',
      writes: PROFILE_WRITES,
      project: registrationProjection,
    },
  ],
  // The retention sweep's scrub (`makeAnonymizeCustomerAccountCommand`): it
  // overwrites the e-mail and both names once a deleted account's restore
  // window has passed. An erasure, never a writer (constitution 4.7.0 XV).
  erasures: [{ action: 'customer_account.anonymized', objectType: 'customer_account' }],
};
