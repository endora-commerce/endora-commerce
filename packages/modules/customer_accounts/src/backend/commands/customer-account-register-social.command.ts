import type { BuyerSelfServiceGrant, Command } from '@endora-commerce/platform/commands';
// D-178 — the co-transactional seam this module consumes; why it is imported
// from `organizations`' `ports` subpath is on the interface.
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { accountCreatedAuditState } from '../services/customer-account-audit-state.js';
import type { CustomerAccountCreatePrepared } from './customer-account-create.command.js';

export interface RegisterSocialInput {
  /**
   * Issue #2023 — the account's `customer_account.create`, prepared by the
   * caller before the transaction opens: the folded e-mail, a random password
   * nobody chose (issue #222, so `passwordSetAt` stays null), no name, the
   * address confirmed and the language of the page the sign-in started on
   * (issue #652, D-292). Its id is the one the personal organisation records as
   * its account link.
   */
  readonly account: CustomerAccountCreatePrepared;
  /** Folded already. */
  readonly email: string;
  /** The store the federated sign-in was started on (feature 154, owner decision D6). */
  readonly salesChannelId: string;
}

/**
 * `customer_account.register_social` — an account created by a federated
 * sign-in, **and** its personal Organization, in one transaction (D-178).
 *
 * `specs/193-admin-form-extensions/` D-300.10, D-300.31: it was a hand-audited
 * `em.transactional` in the `mfa` seam, and a root Command started there would
 * have opened a transaction of its own. As a Command it runs the provisioning
 * (`organization.personal.provision`) as its child through `run`, on its one
 * transaction, and records the entry the seam wrote by hand — the same action,
 * object and state. It is a buyer's own write under the anonymous system
 * actor, so it declares `buyerSelfService` (listed in the manifest's
 * `buyerSelfServiceActions`) and its children inherit it.
 *
 * Issue #2023 — the account row is written by the prepared
 * `customer_account.create`, run as the second child once the organisation is
 * provisioned, so a module's hook on the creation runs on a first federated
 * sign-in too, and a refusal rolls the organisation back with the account. The
 * child is the field-set writer (D-300.96) and carries no grant of its own.
 *
 * The provider sends no name with the claim the seam reads, so the
 * organisation is named from the address' local part — what
 * `PersonalOrganizationService.personalName` falls back to.
 */
export function makeRegisterSocialCommand(
  deps: {
    readonly personalOrganizations: Pick<PersonalOrganizationProvisionApi, 'provisionFor'>;
    /**
     * The buyer-self-service grant of `customer_account.register_social`
     * (`specs/189-command-middleware/` D-296.14), from this module's
     * `ctx.buyerSelfServiceGrant`.
     */
    readonly buyerSelfService: BuyerSelfServiceGrant;
  },
  input: RegisterSocialInput,
): Command<{ id: string; organizationId: string | null }> {
  return {
    action: 'customer_account.register_social',
    objectType: 'customer_account',
    objectId: input.account.customerAccountId,
    buyerSelfService: deps.buyerSelfService,
    run: async ({ em, run }) => {
      if (!run) {
        throw new Error(
          'customer_account.register_social runs its personal organisation and its account as child Commands; run it on the bus.',
        );
      }
      const organization = await deps.personalOrganizations.provisionFor(
        { em, run },
        { customerAccountId: input.account.customerAccountId, email: input.email, salesChannelId: input.salesChannelId },
      );
      // The individual administers their personal Organization (owner ruling
      // PR-3, research R-34) — the provisioning answer's id, because the role
      // row exists only in this transaction.
      const record = await run(
        input.account.command({ organizationId: organization.id, organizationRoleId: organization.administratorRoleId }),
      );
      return {
        result: { id: record.id, organizationId: record.organizationId },
        before: null,
        after: accountCreatedAuditState(record),
      };
    },
  };
}
