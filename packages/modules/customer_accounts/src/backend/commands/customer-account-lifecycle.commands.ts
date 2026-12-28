import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CUSTOMER_ACCOUNT_BLOCKED_EVENT,
  CUSTOMER_ACCOUNT_DELETED_EVENT,
  ERROR_CODES,
  isUuidShape,
  type AuthSessionPort,
  type CustomerAccountOutbox,
  type CustomerAccountRecord,
  type CustomerAccountBlockedEventV1,
  type CustomerAccountDeletedEventV1,
  type CustomerAccountUpdateHookData,
  type CustomFieldMerge,
} from '@endora-commerce/contracts';
import type { Command, CommandEvent } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { blockAuditState, changedKeys } from '../services/customer-account-audit-state.js';
import { accountValues, recordAccountValueChange } from '../services/customer-account-value-store.js';
import {
  entityManagerAccountRoleStore,
  lockForDepletionGuard,
  type OrganizationFactsOn,
} from './customer-account-role-rules.js';

/**
 * The account lifecycle `customers`' admin screens run, as Commands
 * (`specs/186-aggregate-ports/` US3, T050, issue #1822): `customer_account.blocked`,
 * `.unblocked`, `.deleted`, `.restored`, `.group_assigned` and
 * `customer.custom_fields.update`.
 *
 * Until 0.113.0 the first five were written by
 * `CustomerAccountLifecycleWriteService` and audited **after** the flush on the
 * audit port's own connection, so an entry could be lost after its write, and
 * no command hook saw them. Each is a Command now, with the action string and
 * the audit state it always recorded, so an account's history reads on
 * unchanged (`specs/conventions/audit-state.md`).
 *
 * Two things the admin route did beside the write moved in with it (FR-013),
 * so a server-side call does them too:
 *
 * - **the depletion guard** of a block and a deletion — `409 ORG_OWNER_DEPLETION`
 *   for the last active, unblocked administrator of a company Organization —
 *   counted under a lock in the write's transaction rather than over a read
 *   before it (research R-17.2), with the Organization's personal flag read on
 *   that transaction under a share lock, so a concurrent conversion to a
 *   company is waited for (issue #1966), in the lock order `lockSubjectAndAdministrators`
 *   states (issue #2211) — `409 VERSION_CONFLICT` when the account changed
 *   Organization or role while the Command waited for it;
 * - **the end of the account's sessions** after a block and a deletion,
 *   deferred to the commit through `afterCommit` (the EventBus's `afterScope`),
 *   so a write that rolls back ends nobody's session, and a session-store
 *   failure is logged without undoing the committed block (R-17.1).
 *
 * A block that blocked the account announces `customer_account.blocked.v1`, and
 * a deletion `customer_account.deleted.v1`, once committed and after the
 * sessions have ended; an unblock and a restore announce nothing.
 *
 * The actor is the bus's: `blockedByAdminUserId` and
 * `deletionRequestedByAdminUserId` are the acting administrator, `null` under
 * the `system` actor of a worker (Principle XIII, research R-4).
 */
export interface CustomerAccountLifecycleCommandDeps {
  /**
   * `organizations`' facts on the Command's own `EntityManager` (issue #1966):
   * the *Administrator* role and, for an administrator only, whether the
   * Organization is personal, under a share lock on its row.
   */
  readonly organizationFacts: OrganizationFactsOn;
  readonly sessions: Pick<AuthSessionPort, 'destroyAllForCustomer'>;
  /** Runs `fn` once the enclosing Command has committed (`EventBus.afterScope`). */
  readonly afterCommit: (fn: () => Promise<void>) => Promise<void>;
}

/** The record the port answers with, built from the row the Command wrote. */
export type LifecycleResult = CustomerAccount;

function customerNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
}

async function loadLive(em: EntityManager, id: string): Promise<CustomerAccount> {
  if (!isUuidShape(id)) throw customerNotFound();
  const account = await em.findOne(CustomerAccount, { id, deletedAt: null });
  if (!account) throw customerNotFound();
  return account;
}

async function loadAny(em: EntityManager, id: string): Promise<CustomerAccount> {
  if (!isUuidShape(id)) throw customerNotFound();
  const account = await em.findOne(CustomerAccount, { id });
  if (!account) throw customerNotFound();
  return account;
}

/**
 * The announcement of an account's withdrawal (`customer_account.blocked.v1`,
 * `customer_account.deleted.v1`), dispatched by the bus once the write has
 * committed and after the work deferred to the commit — so a subscriber sees
 * the account's sessions already ended. Ids only.
 */
export function accountWithdrawnEvent(
  eventName: typeof CUSTOMER_ACCOUNT_BLOCKED_EVENT | typeof CUSTOMER_ACCOUNT_DELETED_EVENT,
  account: { readonly id: string; readonly organizationId: string },
): CommandEvent<CustomerAccountBlockedEventV1 | CustomerAccountDeletedEventV1> {
  const payload: CustomerAccountBlockedEventV1 & CustomerAccountDeletedEventV1 = {
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    customerAccountId: account.id,
    organizationId: account.organizationId,
  };
  return { eventName, payload };
}

function endSessionsAfterCommit(deps: CustomerAccountLifecycleCommandDeps, customerAccountId: string): Promise<void> {
  return deps.afterCommit(() => deps.sessions.destroyAllForCustomer(customerAccountId));
}

/**
 * `customer_account.blocked`. Idempotent: an account already blocked records
 * nothing and ends no session. `blockSource` is `staff` — the operator's block;
 * an Organization owner's (`org_owner`) is not this Command.
 */
export function makeBlockCustomerAccountCommand(
  deps: CustomerAccountLifecycleCommandDeps,
  input: { readonly customerAccountId: string; readonly reason: string | null },
): Command<LifecycleResult> {
  // Set by `run` when it blocked the account; the bus calls `event` after it.
  let blocked = false;
  return {
    action: 'customer_account.blocked',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    event: (account) => (blocked ? accountWithdrawnEvent(CUSTOMER_ACCOUNT_BLOCKED_EVENT, account) : undefined),
    run: async ({ em, actor }) => {
      const account = await loadLive(em, input.customerAccountId);
      if (account.blockedAt) return { result: account, skipAudit: true };
      // Issue #2211 — the lock order of `lockSubjectAndAdministrators`; then every
      // decision on the reloaded, locked row.
      const { lastAdministrator } = await lockForDepletionGuard(
        deps.organizationFacts(em),
        entityManagerAccountRoleStore(em),
        account,
      );
      if (account.deletedAt) throw customerNotFound();
      if (account.blockedAt) return { result: account, skipAudit: true };
      if (lastAdministrator) {
        throw new HttpError(
          409,
          ERROR_CODES.ORG_OWNER_DEPLETION,
          'Cannot block the last organization administrator; the organization would be left without an admin.',
        );
      }
      const before = blockAuditState(account);
      account.blockedAt = new Date();
      account.blockSource = 'staff';
      account.blockedByAdminUserId = actor.actorAdminUserId;
      account.blockedByCustomerAccountId = null;
      account.blockReason = input.reason;
      await em.flush();
      blocked = true;
      // Revoke the sessions so the block takes effect at once (feature 040 SC-002).
      await endSessionsAfterCommit(deps, account.id);
      return { result: account, before, after: blockAuditState(account) };
    },
  };
}

/** `customer_account.unblocked`. Idempotent, the same way round. */
export function makeUnblockCustomerAccountCommand(input: {
  readonly customerAccountId: string;
}): Command<LifecycleResult> {
  return {
    action: 'customer_account.unblocked',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    run: async ({ em }) => {
      const account = await loadLive(em, input.customerAccountId);
      if (!account.blockedAt) return { result: account, skipAudit: true };
      const before = blockAuditState(account);
      account.blockedAt = null;
      account.blockSource = null;
      account.blockedByAdminUserId = null;
      account.blockedByCustomerAccountId = null;
      account.blockReason = null;
      await em.flush();
      return { result: account, before, after: blockAuditState(account) };
    },
  };
}

/** `customer_account.deleted` — the soft delete, then the end of the account's sessions. */
export function makeSoftDeleteCustomerAccountCommand(
  deps: CustomerAccountLifecycleCommandDeps,
  input: { readonly customerAccountId: string },
): Command<LifecycleResult> {
  return {
    action: 'customer_account.deleted',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    // `run` either soft-deletes the account or throws, so a result is a deletion.
    event: (account) => accountWithdrawnEvent(CUSTOMER_ACCOUNT_DELETED_EVENT, account),
    run: async ({ em, actor }) => {
      const account = await loadAny(em, input.customerAccountId);
      if (account.deletedAt) {
        throw new HttpError(409, ERROR_CODES.CUSTOMER_ALREADY_DELETED, 'Customer is already deleted.');
      }
      // A personal Organization's sole member is its administrator; deleting
      // them is how that Organization ends (PR-3). Issue #2211 — the lock
      // order of `lockSubjectAndAdministrators`; then every decision on the reloaded row.
      const { lastAdministrator } = await lockForDepletionGuard(
        deps.organizationFacts(em),
        entityManagerAccountRoleStore(em),
        account,
      );
      if (account.deletedAt) {
        throw new HttpError(409, ERROR_CODES.CUSTOMER_ALREADY_DELETED, 'Customer is already deleted.');
      }
      if (lastAdministrator) {
        throw new HttpError(409, ERROR_CODES.ORG_OWNER_DEPLETION, 'Cannot delete the last organization administrator.');
      }
      const deletedAt = new Date();
      account.deletedAt = deletedAt;
      account.deletionRequestedByAdminUserId = actor.actorAdminUserId;
      await em.flush();
      await endSessionsAfterCommit(deps, account.id);
      return { result: account, before: { deletedAt: null }, after: { deletedAt: deletedAt.toISOString() } };
    },
  };
}

/**
 * `customer_account.restored`. An anonymised account cannot be restored. The
 * restore window `customers.deletion_retention_days` is `customers`' policy and
 * is its admin route's gate, not this Command's.
 */
export function makeRestoreCustomerAccountCommand(input: {
  readonly customerAccountId: string;
}): Command<LifecycleResult> {
  return {
    action: 'customer_account.restored',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    run: async ({ em }) => {
      const account = await loadAny(em, input.customerAccountId);
      if (!account.deletedAt) {
        throw new HttpError(409, ERROR_CODES.CUSTOMER_NOT_DELETED, 'Customer is not deleted.');
      }
      if (account.anonymizedAt) {
        throw new HttpError(
          409,
          ERROR_CODES.CUSTOMER_RESTORE_WINDOW_ELAPSED,
          'The restore window has elapsed; this account has been permanently anonymized.',
        );
      }
      account.deletedAt = null;
      account.deletionRequestedByAdminUserId = null;
      await em.flush();
      return { result: account, before: { deletedAt: 'set' }, after: { deletedAt: null } };
    },
  };
}

/** `customer_account.group_assigned` — `null` clears the direct group. */
export function makeSetCustomerGroupCommand(input: {
  readonly customerAccountId: string;
  readonly customerGroupId: string | null;
}): Command<LifecycleResult> {
  return {
    action: 'customer_account.group_assigned',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    run: async ({ em }) => {
      const account = await loadLive(em, input.customerAccountId);
      const before = { customerGroupId: account.customerGroupId ?? null };
      account.customerGroupId = input.customerGroupId;
      await em.flush();
      return { result: account, before, after: { customerGroupId: input.customerGroupId } };
    },
  };
}

/**
 * `customer.custom_fields.update` (feature 055) — the caller's merge, run
 * between this Command's load and its write so a concurrent patch is not lost.
 * The entry names the keys whose value changed, never the values (D-288), which
 * this module's value store keeps (issue #3627). A save that changes no value records nothing.
 *
 * Hookable, both phases (`specs/193-admin-form-extensions/` FR-110): a hook is
 * handed the after-state through `toRecord`, which the caller builds with what
 * it already knows of the account's second factor.
 */
export function makeSetCustomerCustomFieldValuesCommand(input: {
  readonly customerAccountId: string;
  readonly merge: CustomFieldMerge;
  readonly toRecord: (account: CustomerAccount) => CustomerAccountRecord;
}): Command<LifecycleResult> {
  // Set by `run`, which the bus calls before `hookData` and `outboxData`.
  let changedCustomFields: readonly string[] = [];
  return {
    action: 'customer.custom_fields.update',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    hookData: (account): CustomerAccountUpdateHookData => ({
      customerAccount: input.toRecord(account),
      changedFields: [],
      changedCustomFields,
    }),
    outboxData: (account): CustomerAccountOutbox => ({
      customerAccountId: account.id,
      organizationId: account.organizationId ?? null,
      changedFields: [],
      changedCustomFields,
    }),
    run: async ({ em }) => {
      let account: CustomerAccount | null = null;
      if (isUuidShape(input.customerAccountId)) {
        // The merge and the stored history are both of the row nobody else is writing. `no key
        // update` lets the records that only reference the account (a consent, a reset token) in.
        await em.execute('select "id" from "customer_accounts" where "id" = ? for no key update', [input.customerAccountId]);
        account = await em.findOne(CustomerAccount, { id: input.customerAccountId }, { refresh: true });
      }
      if (!account) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer not found.');
      const current = { ...(account.customFieldValues ?? {}) };
      const valuesBefore = accountValues(account);
      account.customFieldValues = await input.merge(current);
      changedCustomFields = changedKeys(current, account.customFieldValues ?? {});
      if (changedCustomFields.length === 0) return { result: account, skipAudit: true };
      const kept = await recordAccountValueChange(em, account.id, valuesBefore, accountValues(account));
      return { result: account, before: null, after: { changedCustomFields, ...kept } };
    },
  };
}
