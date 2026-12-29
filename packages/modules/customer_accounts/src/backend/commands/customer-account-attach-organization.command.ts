import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { organizationMoveAuditState } from '../services/customer-account-audit-state.js';
import { markAccountValuesBeforeMove } from '../services/customer-account-value-store.js';

export interface AttachCustomerAccountToOrganizationDeps {
  /**
   * Issue #2146 — `organizations`' rule on who may join a personal
   * Organization (#1407), asked on the Command's transaction; issue #2234 —
   * the target's share lock and its role, on that transaction.
   */
  readonly personalMembership: Pick<
    PersonalOrganizationProvisionApi,
    'assertMembershipAllowedWithin' | 'organizationWithin' | 'findRoleWithin'
  >;
}

export interface AttachCustomerAccountToOrganizationInput {
  readonly customerAccountId: string;
  readonly organizationId: string;
  readonly organizationRoleId: string;
}

/**
 * `customer_account.attach_organization` (issue #2474) — the deprecated
 * `customerAccountMemberWritePort.attachToOrganization`: an account bound into
 * an Organization under a role.
 *
 * The rule, the locks and the write run on the Command's transaction, in the
 * order the direct write had (issues #2146, #2234), and the Command Bus writes
 * the one audit entry there. A refusal throws and rolls back: nothing is
 * written and no entry recorded.
 *
 * The entry has the shape the service wrote by hand before: a tenant move by
 * name (D-288) — the role by id on each side and `changedFields`, never an
 * Organization id.
 */
export function makeAttachCustomerAccountToOrganizationCommand(
  deps: AttachCustomerAccountToOrganizationDeps,
  input: AttachCustomerAccountToOrganizationInput,
): Command<CustomerAccount> {
  return {
    action: 'customer_account.attach_organization',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    run: async ({ em }) => {
      const row = await em.findOne(CustomerAccount, { id: input.customerAccountId });
      if (!row) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer account not found.');
      }
      // The single-owner rule of a personal Organization (#1407), asked for
      // every caller: only its owner may be bound into one.
      if (row.organizationId !== input.organizationId) {
        await deps.personalMembership.assertMembershipAllowedWithin(em, input.organizationId, row.id);
      }
      // Issue #2234 — Phase 1 of the lock order on `lockSubjectAndAdministrators`
      // (`customer-account-role-rules.ts`): the target `for share` before the
      // write locks the account, then its role read again — `404` when a role
      // deletion committed meanwhile, rather than a foreign-key failure.
      await deps.personalMembership.organizationWithin(em, input.organizationId, 'for_share');
      if ((await deps.personalMembership.findRoleWithin(em, input.organizationId, input.organizationRoleId)) === null) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization role not found.');
      }
      const before = {
        organizationId: row.organizationId ?? null,
        organizationRoleId: row.organizationRoleId ?? null,
      };
      // The role moves with the Organization: the composite foreign key refuses
      // the previous Organization's role (`specs/170-organization-roles/` R-34).
      row.organizationId = input.organizationId;
      row.organizationRoleId = input.organizationRoleId;
      await em.flush();
      if (before.organizationId !== input.organizationId) await markAccountValuesBeforeMove(em, row.id);
      // A tenant move by name: the Organization ids stay out of the audit log (D-288).
      const move = organizationMoveAuditState(before, {
        organizationId: input.organizationId,
        organizationRoleId: input.organizationRoleId,
      });
      return { result: row, before: move.stateBefore, after: move.stateAfter };
    },
  };
}
