import {
  CUSTOMER_ACCOUNT_ORGANIZATION_ROLE_CHANGED_EVENT,
  type CustomerAccountRoleChangeResult,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import {
  eventEnvelope,
  lockRoleOrganization,
  lockSubjectAndAdministrators,
  memberNotFound,
  memberState,
  roleSnapshot,
  type CustomerAccountRoleCommandDeps,
} from './customer-account-role-rules.js';

export interface PromoteOrganizationAdminInput {
  readonly organizationId: string;
  readonly customerAccountId: string;
}

/**
 * `customer_account.promote_organization_admin` — the operator's break-glass
 * promotion (`specs/170-organization-roles/` WP-02b;
 * `contracts/commands-audit-events.md` §2; research R-32).
 *
 * The path an operator reaches *because* an Organization has no administrator
 * left, so it has no last-administrator guard. Assigns the Organization's
 * *Administrator* role; idempotent — an account that
 * already holds it records nothing and emits nothing. `409 VERSION_CONFLICT`
 * when the account changed Organization or role while the Command waited for
 * its lock (issue #2234).
 *
 * Audited against the Organization with `{ customerAccountId, role }` refs;
 * `customer_account.organization_role_changed.v1` is emitted on commit.
 */
export function makePromoteOrganizationAdminCommand(
  deps: CustomerAccountRoleCommandDeps,
  input: PromoteOrganizationAdminInput,
): Command<CustomerAccountRoleChangeResult> {
  return {
    action: 'customer_account.promote_organization_admin',
    objectType: 'organization',
    objectId: input.organizationId,
    run: async ({ em }) => {
      const store = deps.store(em);
      const facts = deps.organizationFacts(em);
      const account = await store.findMember(input.organizationId, input.customerAccountId);
      if (account === null) throw memberNotFound();
      const administratorRoleId = await facts.predefinedRoleId(input.organizationId, 'administrator');
      const fromRoleId = account.organizationRoleId;
      const result: CustomerAccountRoleChangeResult = {
        organizationId: input.organizationId,
        customerAccountId: account.id,
        fromRoleId,
        toRoleId: administratorRoleId,
      };
      if (fromRoleId === administratorRoleId) {
        return { result, skipAudit: true };
      }
      // The lock order of `lockSubjectAndAdministrators` (issue #2234): the
      // Organization `for share` and the role read again, then the account and
      // its reload, which refuses `409 VERSION_CONFLICT` if it moved on
      // meanwhile. No guard: it only adds an administrator.
      await lockRoleOrganization(facts, input.organizationId, administratorRoleId);
      const { satisfied } = await lockSubjectAndAdministrators(store, account, null, {
        organizationId: input.organizationId,
        roleId: administratorRoleId,
      });
      // A concurrent promotion committed first: idempotent, as when it is read so.
      if (satisfied) return { result: { ...result, fromRoleId: administratorRoleId }, skipAudit: true };
      const before = memberState(account.id, await roleSnapshot(facts, input.organizationId, fromRoleId));
      account.organizationRoleId = administratorRoleId;
      await store.save(account);
      return {
        result,
        before,
        after: memberState(account.id, { id: administratorRoleId, name: null, kind: 'administrator' }),
      };
    },
    event: (result) =>
      result.fromRoleId === result.toRoleId
        ? undefined
        : {
            eventName: CUSTOMER_ACCOUNT_ORGANIZATION_ROLE_CHANGED_EVENT,
            payload: { ...eventEnvelope(), ...result },
          },
  };
}
