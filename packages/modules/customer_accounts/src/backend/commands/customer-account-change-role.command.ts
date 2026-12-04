import {
  CUSTOMER_ACCOUNT_ORGANIZATION_ROLE_CHANGED_EVENT,
  ERROR_CODES,
  type CustomerAccountRoleChangeInput,
  type CustomerAccountRoleChangeResult,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  eventEnvelope,
  lockMember,
  lockRoleOrganization,
  memberNotFound,
  memberState,
  roleSnapshot,
  type CustomerAccountRoleCommandDeps,
} from './customer-account-role-rules.js';

/**
 * `customer_account.change_role` (`specs/170-organization-roles/` WP-02b;
 * `contracts/commands-audit-events.md` §2–§3; research R-22, R-23, R-29, R-32;
 * FR-005, FR-065).
 *
 * Moves a member of the Organization to another role **of that Organization**:
 *
 * - an account that is not a member (or, unless `includeRemoved`, a removed
 *   one) and a role the Organization does not have both answer `404 NOT_FOUND`
 *   — another Organization's role is not distinguishable from a missing one
 *   (FR-005, Principle XI);
 * - stepping down from *Administrator* is refused `409 CANNOT_DEMOTE_LAST_ADMIN`
 *   when no other active administrator would remain, counted under a lock
 *   (R-29);
 * - `409 VERSION_CONFLICT` when the account changed Organization or role while
 *   the Command waited for its lock (issue #2211);
 * - `404 NOT_FOUND` for the role, too, when a role deletion committed while the
 *   Command waited for the Organization (issue #2234);
 * - an account already holding the role records nothing and emits nothing.
 *
 * Audited against the Organization (R-32) with `{ customerAccountId, role: { id,
 * name, kind } }` before and after; `customer_account.organization_role_changed.v1`
 * is emitted on commit. It runs on its own or as a child of
 * `organization_role.delete` through `ctx.run` — the same code either way.
 */
export function makeChangeCustomerAccountRoleCommand(
  deps: CustomerAccountRoleCommandDeps,
  input: CustomerAccountRoleChangeInput,
): Command<CustomerAccountRoleChangeResult> {
  return {
    action: 'customer_account.change_role',
    objectType: 'organization',
    objectId: input.organizationId,
    run: async ({ em }) => {
      const store = deps.store(em);
      const facts = deps.organizationFacts(em);
      const account = await store.findMember(input.organizationId, input.customerAccountId, {
        includeRemoved: input.includeRemoved === true,
      });
      if (account === null) throw memberNotFound();
      const target = await facts.findRole(input.organizationId, input.roleId);
      if (target === null) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization role not found.');
      }
      const fromRoleId = account.organizationRoleId;
      const result: CustomerAccountRoleChangeResult = {
        organizationId: input.organizationId,
        customerAccountId: account.id,
        fromRoleId,
        toRoleId: target.id,
      };
      if (fromRoleId === target.id) return { result, skipAudit: true };

      // Issue #2211 — the lock order of `lockSubjectAndAdministrators`: the
      // Organization `for share` and the target role read again (#2234,
      // `404` when a deletion took it meanwhile), then the account, with the
      // administrators when it steps down, then a reload that refuses `409
      // VERSION_CONFLICT` if it moved on meanwhile.
      await lockRoleOrganization(facts, input.organizationId, target.id);
      const { lastAdministrator, satisfied } = await lockMember(facts, store, account, {
        guard: target.kind !== 'administrator',
        targetRoleId: target.id,
      });
      if (account.deletedAt && input.includeRemoved !== true) throw memberNotFound();
      // Issue #2234 — a concurrent identical change committed first: nothing to do.
      if (satisfied) return { result: { ...result, fromRoleId: target.id }, skipAudit: true };
      if (lastAdministrator) {
        throw new HttpError(409, ERROR_CODES.CANNOT_DEMOTE_LAST_ADMIN, 'Cannot demote the only organization admin.');
      }
      const before = memberState(account.id, await roleSnapshot(facts, input.organizationId, fromRoleId));
      account.organizationRoleId = target.id;
      await store.save(account);
      return {
        result,
        before,
        after: memberState(account.id, { id: target.id, name: target.name, kind: target.kind }),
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
