import { hookableAction } from '@endora-commerce/contracts';

/**
 * The two self-registrations as writers of the `customer_account` field set
 * (`specs/193-admin-form-extensions/` D-300.33, R-26.8; FR-113).
 *
 * `customer_account.register_standalone` and `customer_account.register_social`
 * write the account row themselves, so under XV they are writers of every
 * field of the set. Neither is a declared hookable action — no module may hook
 * them, and a hook registered on either is refused at composition — so each is
 * a **rule-check-only** writer, whose Command supplies this hook data for the
 * field-rule check alone. Module-local, like the refs below.
 *
 * Both are skipped as buyer self-service when the storefront says so
 * (`register_social` always, `register_standalone` when its caller passes the
 * flag) and bound when a system caller does not (D-300.10 as amended).
 */
export interface CustomerAccountRegistrationHookData {
  /** The profile the registration wrote: the folded e-mail and the names, empty where the provider sent none. */
  readonly customerAccount: {
    readonly id: string;
    readonly email: string;
    readonly firstName: string;
    readonly lastName: string;
  };
}

export const CUSTOMER_ACCOUNT_REGISTER_STANDALONE_RULE_CHECK = hookableAction<CustomerAccountRegistrationHookData>(
  'customer_account.register_standalone',
  'customer_account',
  ['beforeCommit'],
);

export const CUSTOMER_ACCOUNT_REGISTER_SOCIAL_RULE_CHECK = hookableAction<CustomerAccountRegistrationHookData>(
  'customer_account.register_social',
  'customer_account',
  ['beforeCommit'],
);
