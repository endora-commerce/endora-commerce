import { CUSTOMER_ACCOUNT_DELETED_EVENT, ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  lockMember,
  memberNotFound,
  memberState,
  roleSnapshot,
  type CustomerAccountRoleCommandDeps,
} from './customer-account-role-rules.js';
import { accountWithdrawnEvent } from './customer-account-lifecycle.commands.js';

export interface RemoveMemberInput {
  readonly organizationId: string;
  readonly customerAccountId: string;
}

/**
 * `customer_account.remove_member` (`specs/170-organization-roles/` WP-02b;
 * `contracts/commands-audit-events.md` §2–§3; research R-29, R-32).
 *
 * Soft-deletes a live member of the Organization (`404 NOT_FOUND` for anyone
 * else). Removing the last active holder of *Administrator* is refused `409
 * CANNOT_REMOVE_LAST_ADMIN`, counted under a lock (R-29); `409 VERSION_CONFLICT`
 * when the account changed Organization or role while it waited (issue #2211). The account keeps its
 * role reference — the foreign key counts removed accounts as holders.
 *
 * Audited against the Organization (R-32): `{ customerAccountId, role }` → `null`.
 * Announces `customer_account.deleted.v1` once it has committed, as a deletion does.
 */
export function makeRemoveMemberCommand(
  deps: CustomerAccountRoleCommandDeps,
  input: RemoveMemberInput,
): Command<void> {
  return {
    action: 'customer_account.remove_member',
    objectType: 'organization',
    objectId: input.organizationId,
    // A removal is the member's soft delete, announced as a deletion: `run`
    // either removes the member or throws.
    event: () =>
      accountWithdrawnEvent(CUSTOMER_ACCOUNT_DELETED_EVENT, {
        id: input.customerAccountId,
        organizationId: input.organizationId,
      }),
    run: async ({ em }) => {
      const store = deps.store(em);
      const facts = deps.organizationFacts(em);
      const account = await store.findMember(input.organizationId, input.customerAccountId);
      if (account === null) throw memberNotFound();
      // Issue #2211 — the lock order of `lockSubjectAndAdministrators` (no Phase 1).
      const { lastAdministrator } = await lockMember(facts, store, account, { guard: true });
      if (account.deletedAt) throw memberNotFound();
      if (lastAdministrator) {
        throw new HttpError(409, ERROR_CODES.CANNOT_REMOVE_LAST_ADMIN, 'Cannot remove the only organization admin.');
      }
      const before = memberState(
        account.id,
        await roleSnapshot(facts, input.organizationId, account.organizationRoleId),
      );
      account.deletedAt = new Date();
      await store.save(account);
      return { result: undefined, before, after: null };
    },
  };
}
