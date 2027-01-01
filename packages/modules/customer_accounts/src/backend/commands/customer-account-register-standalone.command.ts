import {
  ERROR_CODES,
  normalizeEmailAddress,
  type CustomerAccountRecord,
  type CustomerAccountStandaloneCreateInput,
} from '@endora-commerce/contracts';
import type { BuyerSelfServiceGrant, Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { currentSalesChannel } from '@endora-commerce/platform/kernel';
// D-178 — the one co-transactional seam this module consumes; why it is imported
// from `organizations`' `ports` subpath rather than `@endora-commerce/contracts`
// is on the interface (its signature carries an `EntityManager`).
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { accountCreatedAuditState, withBuyerSelfServiceCaller } from '../services/customer-account-audit-state.js';
import type { CustomerAccountCreatePrepared } from './customer-account-create.command.js';

export interface RegisterStandaloneDeps {
  readonly personalOrganizations: Pick<PersonalOrganizationProvisionApi, 'provisionFor'>;
}

/**
 * `customer_account.register_standalone` (`specs/186-aggregate-ports/` T050,
 * issue #1822) — an individual's self-registration: the account **and** its
 * personal Organization, in the Command's one transaction (D-178).
 *
 * It was `CustomerAccountLifecycleWriteService.createStandalone`, a hand-audited
 * transaction run in an EventBus scope (issue #1926) so the Organization's
 * channel binding dropped the access cache after the commit. The bus opens
 * that scope itself, so the binding keeps its order. On the anonymous
 * registration route the request is in system scope, so the entry has no
 * actor — as it had.
 *
 * Issue #2023 — the account row is written by `customer_account.create`, run as
 * this Command's child after `organization.personal.provision`: the shape of
 * `organizations`' `organization.register`. The caller prepares it before the
 * transaction opens (the password is hashed there: argon2 is slow by design,
 * and the transaction holds a connection), and the preparation's id is the one
 * the Organization records as its account link before the account row exists.
 * So a module's hook on `customer_account.create` runs on a storefront
 * registration too, and a refusal rolls the Organization back with the
 * account. The child is the field-set writer (D-300.96); it carries no grant of
 * its own and inherits this Command's buyer-self-service claim.
 *
 * The e-mail is refused `409 EMAIL_ALREADY_REGISTERED` by this Command's
 * pre-check, before anything is provisioned, and by the child's own pre-check
 * and unique index for the race this one cannot see. This Command keeps its own
 * entry, with the state the hand audit wrote.
 */
export function makeRegisterStandaloneCommand(
  deps: RegisterStandaloneDeps,
  input: Omit<CustomerAccountStandaloneCreateInput, 'password'> & { readonly account: CustomerAccountCreatePrepared },
  options: {
    /**
     * `specs/193-admin-form-extensions/` D-300.10 as amended by D-300.31 — the
     * caller says this is a buyer's own storefront registration. Its children
     * `organization.personal.provision` and `customer_account.create` inherit
     * it, so a deployment's field rule does not refuse the visitor; without it
     * a `system` caller is bound. The claim is this module's grant of
     * `customer_account.register_standalone` (`specs/189-command-middleware/`
     * D-296.14), which the port puts here when its caller passes the option.
     */
    readonly buyerSelfService?: BuyerSelfServiceGrant;
    /**
     * Issue #2250 — the module whose call grant the port checked, recorded in
     * this Command's after-state as `buyerSelfServiceCaller`; absent, no key.
     * The child's entry never names it.
     */
    readonly buyerSelfServiceCaller?: string;
  } = {},
): Command<CustomerAccountRecord> {
  const customerAccountId = input.account.customerAccountId;
  return {
    action: 'customer_account.register_standalone',
    objectType: 'customer_account',
    objectId: customerAccountId,
    ...(options.buyerSelfService ? { buyerSelfService: options.buyerSelfService } : {}),
    run: async ({ em, run }) => {
      if (!run) {
        throw new Error(
          'customer_account.register_standalone runs its personal organisation and its account as child Commands; run it on the bus.',
        );
      }
      // Folded, like every write and read of this column.
      const email = normalizeEmailAddress(input.email);
      // Before anything is provisioned: a taken address answers 409 at once.
      if (await em.findOne(CustomerAccount, { email })) throw emailTaken();
      // D-300.31 — `organization.personal.provision`, as this Command's child.
      // A `ModuleDisabledError` from it reaches the caller as the 503 it is.
      const organization = await deps.personalOrganizations.provisionFor({ em, run }, {
        customerAccountId,
        email,
        firstName: input.firstName,
        lastName: input.lastName,
        // Feature 154 (owner decision D6) — the store the visitor registers on
        // becomes the personal organisation's channel; outside a request there
        // is none and the default applies.
        salesChannelId: currentSalesChannel()?.id ?? null,
      });
      // Issue #2023 — the account, as the child `customer_account.create`. The
      // individual administers their own personal Organization (owner ruling
      // PR-3, research R-34).
      const account = await run(
        input.account.command({ organizationId: organization.id, organizationRoleId: organization.administratorRoleId }),
      );
      // Issue #2250 — a buyer's own registration names its calling module.
      const after = withBuyerSelfServiceCaller(accountCreatedAuditState(account), options.buyerSelfServiceCaller);
      return { result: account, before: null, after };
    },
  };
}

function emailTaken(): HttpError {
  return new HttpError(409, ERROR_CODES.EMAIL_ALREADY_REGISTERED, 'An account with this email already exists.');
}
