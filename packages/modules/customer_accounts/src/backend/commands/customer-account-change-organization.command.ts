import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import {
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  ERROR_CODES,
  isUuidShape,
  mergeIdOfScopeReason,
  type CustomerAccountOrganizationChangedEvent,
  type CustomerAccountOrganizationChangeHookData,
  type CustomerAccountOrganizationChangeOutbox,
  type CustomerAccountRecord,
  type MembershipChangeInput,
  type MembershipChangeMode,
  type MembershipDetachCommandInput,
  type MembershipChangeResult,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { RecordMergeService } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { organizationMoveAuditState } from '../services/customer-account-audit-state.js';
import { markAccountValuesBeforeMove } from '../services/customer-account-value-store.js';
import {
  entityManagerAccountRoleStore,
  lockOrganizations,
  lockSubjectAndAdministrators,
  rereadRole,
  type OrganizationLock,
  type OrganizationFactsOn,
} from './customer-account-role-rules.js';

/**
 * `customer_account.organization.change` — the membership move of
 * `specs/191-membership-join-requests/contracts/membership-port.md` §3, in
 * three modes:
 *
 *  - `move`: an account moves to another Organization with a role of it
 *    (absent: the target's *Member*, or the *Administrator* provisioning gives
 *    when the account is the target's recorded personal owner, issue #2147).
 *    The last active administrator of a
 *    **company** may not leave it (`409 ORG_OWNER_DEPLETION`), under the
 *    holder lock; nor may the last active administrator of any Organization
 *    be moved into it with another role (issue #2226), which is a demotion
 *    guarded as `change_role` guards one; and no account may move
 *    into a personal Organization that is not its own (issue #1407,
 *    `422 ORGANIZATION_PERSONAL`, `organizations`' rule asked on this
 *    Command's own transaction through
 *    `PersonalOrganizationProvisionApi.assertMembershipAllowedWithin`, #2188),
 *    whatever the move's `source`;
 *  - `detach_to_personal` (191 WP-1, #1831): the D-178 detach — to the
 *    account's **own** personal Organization, provisioned on this Command's
 *    transaction if it has never existed (`organization.personal.provision`
 *    as a child, through `personalOrganizationProvisionApi`), as its
 *    *Administrator* (owner ruling PR-3 of spec 170). The company
 *    last-administrator refusal holds as for a move;
 *  - `merge` (`specs/192-organization-merge/contracts/membership-merge-mode.md` §2): an Organization merge
 *    moving the loser's members to the survivor. Accepted only inside that
 *    merge's own system scope while it runs from the account's Organization
 *    into the target (`409 RECORD_MERGE_IN_PROGRESS` otherwise), with the
 *    role the merge's role map names, which must be the target's. It skips
 *    the last-administrator refusal — the source is archived, not depleted —
 *    and moves a removed (soft-deleted) account too, so no row is left naming
 *    the archived loser. An account already in the survivor is not written,
 *    whatever its role (issue #2239): the Command answers its no-op.
 *
 * One audit entry per account (191 FR-005): `organizationMoveAuditState` plus
 * `mode`, `source` and, for a merge, `mergeId` — ids and codes only (D-288).
 * Hookable (`beforeCommit`, `afterCommit`), not reversible, and it publishes
 * `customer_account.organization_changed.v1` with its `mode` on commit
 * (R-5: hook and outbox consumers tell a merge from a move). The same place
 * and role writes, audits and emits nothing. Sessions are not touched.
 */
export interface ChangeOrganizationCommandDeps {
  /**
   * Issue #1966 — `organizations`' facts on this Command's own `EntityManager`:
   * the target and the source, the target's roles, and (#2147) whether the
   * account is the owner a personal target records, which alone takes its
   * *Administrator* by default.
   */
  readonly organizationFacts: OrganizationFactsOn;
  /**
   * Issue #1407 — `organizations`' rule on who may join a personal
   * Organization: only the person it was made for. Asked in the mode `move`
   * when the Organization changes,
   * on this Command's own transaction (#2188): a legacy personal Organization
   * with no recorded owner is row-locked before its members are counted, so
   * two concurrent moves into it are serialised and the second is refused.
   */
  readonly personalMembership: () => Pick<PersonalOrganizationProvisionApi, 'assertMembershipAllowedWithin'>;
  readonly recordMerge: () => Pick<RecordMergeService, 'getWithin'>;
  /** D-178 — the detach's destination, provisioned on this Command's transaction. */
  readonly personalOrganizations: () => Pick<PersonalOrganizationProvisionApi, 'provisionFor'>;
  readonly toRecord: (account: CustomerAccount) => Promise<CustomerAccountRecord>;
}

interface ChangeOutcome extends MembershipChangeResult {
  readonly fromOrganizationIsPersonal: boolean;
  readonly toOrganizationIsPersonal: boolean;
  readonly source: string;
  readonly mergeId: string | null;
}

function notFound(message: string): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, message);
}

function notThisMerge(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.RECORD_MERGE_IN_PROGRESS,
    'A membership move in the merge mode runs only inside the merge that moves this account.',
  );
}

function isDetach(input: MembershipChangeInput | MembershipDetachCommandInput): input is MembershipDetachCommandInput {
  return 'mode' in input && input.mode === 'detach_to_personal';
}

export function makeChangeOrganizationCommand(
  deps: ChangeOrganizationCommandDeps,
  request: MembershipChangeInput | MembershipDetachCommandInput,
): Command<ChangeOutcome> & { readonly action: 'customer_account.organization.change'; readonly objectType: 'customer_account' } {
  const detach = isDetach(request);
  const input: MembershipChangeInput | null = detach ? null : request;
  const mode: MembershipChangeMode = detach ? 'detach_to_personal' : input?.merge ? 'merge' : 'move';
  return {
    action: 'customer_account.organization.change',
    objectType: 'customer_account',
    objectId: request.customerAccountId,
    ...(request.extensions ? { extensions: request.extensions } : {}),
    run: async ({ em, run }) => {
      const facts = deps.organizationFacts(em);
      // Issue #2211 — the lock order is stated on `lockSubjectAndAdministrators` in
      // `customer-account-role-rules.ts`: Phase 0 reads (steps 1–5), Phase 1
      // the Organization rows in id order (6), Phase 2 the account with the
      // source's administrators in one statement and Phase 3 its reload (7),
      // Phase 4 the writes (8). The mode `merge` takes its survivor first (0)
      // and then locks the account.
      // 1. The account: unlocked until Phase 2, except in a merge.
      if (!isUuidShape(request.customerAccountId)) {
        throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
      }
      // 0. The mode `merge`'s Phase 1 (issue #2234): the survivor, whose role
      //    it writes, `for share` before the account. It runs as its own
      //    Command, so its merge holds no Organization row for it.
      const survivor = mode === 'merge' ? await facts.organization(input!.organizationId, 'for_share') : null;
      const account = await em.findOne(
        CustomerAccount,
        { id: request.customerAccountId },
        mode === 'merge' ? { lockMode: LockMode.PESSIMISTIC_WRITE } : {},
      );
      if (account === null || (account.deletedAt && mode !== 'merge')) {
        throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
      }
      const fromOrganizationId = account.organizationId;

      // 2. The merge mode is its merge's alone (membership-merge-mode §2.1).
      if (input?.merge) {
        const { mergeId } = input.merge;
        if (mergeIdOfScopeReason(getTenantContext()?.reason) !== mergeId) throw notThisMerge();
        const merge = await deps.recordMerge().getWithin(em, mergeId);
        if (
          merge === null ||
          merge.hostType !== 'organization' ||
          merge.state !== 'running' ||
          merge.loserId !== input.merge.fromOrganizationId ||
          merge.survivorId !== input.organizationId
        ) {
          throw notThisMerge();
        }
        if (fromOrganizationId !== input.merge.fromOrganizationId && fromOrganizationId !== input.organizationId) {
          throw notThisMerge();
        }
        if (input.organizationRoleId === undefined) {
          throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A merge moves an account with the role its role map names.');
        }
        // Issue #2239 (membership-merge-mode §2 point 8) — an account already
        // in the survivor is done, whatever its role: its role there is the
        // merge's own earlier write (a re-run) or a later write the unfrozen
        // survivor allowed, never the stale one the batch read mapped. Decided
        // on the locked row, so it writes, audits and emits nothing — and so
        // never demotes the survivor's last Administrator.
        if (fromOrganizationId === input.organizationId) {
          return {
            result: {
              fromOrganizationId,
              toOrganizationId: fromOrganizationId,
              organizationRoleId: account.organizationRoleId,
              mode,
              fromOrganizationIsPersonal: survivor?.isPersonal === true,
              toOrganizationIsPersonal: survivor?.isPersonal === true,
              source: request.source,
              mergeId,
              customerAccount: await deps.toRecord(account),
              changed: false,
            },
            skipAudit: true,
          };
        }
      }

      // 3. A move's target and its role (191 R-4): given, or the target's
      //    Member; never another Organization's. A detach's target is the
      //    account's own personal Organization, provisioned in Phase 4 (8a)
      //    so the account's lock keeps serialising two detaches of it.
      let toOrganizationId: string | null = null;
      let roleId: string | null = null;
      let toOrganizationIsPersonal = true;
      if (!detach) {
        // Compared below with the account's own Organization, whose id has one spelling.
        const move = { ...input!, organizationId: input!.organizationId.toLowerCase() };
        const target = await facts.organization(move.organizationId, 'none');
        if (target === null || target.deletedAt || target.mergedIntoOrganizationId) throw notFound('Organization not found.');
        toOrganizationId = move.organizationId;
        toOrganizationIsPersonal = target.isPersonal;
        // Issue #2147 — absent a named role, the recorded owner returning to
        // its own personal Organization gets the role provisioning gave it
        // (Administrator, owner ruling PR-3 of spec 170). Nobody else does:
        // step 6 (#1407) is not asked when the account stays where it is, so
        // being in a personal Organization proves nothing — a member taken in
        // before #1407, or any member of a legacy one with no recorded owner,
        // gets Member, as every other move does.
        const ownerReturning =
          move.organizationRoleId === undefined &&
          target.isPersonal &&
          (await facts.isOwnPersonalOrganization(move.organizationId, account.id));
        roleId =
          move.organizationRoleId ??
          (await facts.predefinedRoleId(move.organizationId, ownerReturning ? 'administrator' : 'member'));
        if ((await facts.findRole(move.organizationId, roleId)) === null) throw notFound('Organization role not found.');
      }

      const base = (fromOrganizationIsPersonal: boolean, to: string, role: string) => ({
        fromOrganizationId,
        toOrganizationId: to,
        organizationRoleId: role,
        mode,
        fromOrganizationIsPersonal,
        toOrganizationIsPersonal,
        source: request.source,
        mergeId: input?.merge?.mergeId ?? null,
      });

      // 5. Already there: nothing written, nothing audited, nothing emitted.
      if (toOrganizationId !== null && roleId !== null && fromOrganizationId === toOrganizationId && account.organizationRoleId === roleId) {
        return {
          result: {
            ...base(toOrganizationIsPersonal, toOrganizationId, roleId),
            customerAccount: await deps.toRecord(account),
            changed: false,
          },
          skipAudit: true,
        };
      }

      // 6. Phase 1 — the Organization rows, in id order, before any account
      //    row. The source, as `organizations` reads it on this transaction:
      //    absent for the pre-D-178 account whose Organization row is missing,
      //    which the repair re-binds. A move and a detach hold it `for share`,
      //    so a concurrent conversion to a company is waited for before step 7
      //    decides whether the source is a company; a merge's source is
      //    archived by its own merge and read unlocked, after the account.
      //    A move also asks `organizations` whether the account may join the
      //    target (issue #1407, on this transaction since #2188): a personal
      //    Organization belongs to the person it was made for, and a legacy
      //    one with no recorded owner is locked `for update` before its members
      //    are counted, so two moves into it are serialised. A detach goes to
      //    the account's own personal Organization, and a merge never targets
      //    one — the merge's own rules refuse a personal Organization first.
      //    Issue #2234 — a move writes a role of its target, so it also holds
      //    the target `for share` (after the rule, inside the target's one
      //    lock step), and then reads the role again: `404` when a role
      //    deletion committed while it waited.
      let source: Awaited<ReturnType<typeof facts.organization>> = null;
      const sourceRead = async (lock: 'for_share' | 'none') => {
        source = await facts.organization(fromOrganizationId, lock);
      };
      const shareTarget = async (to: string) => {
        await facts.organization(to, 'for_share');
      };
      if (mode === 'merge') {
        if (fromOrganizationId !== toOrganizationId) await sourceRead('none');
      } else if (fromOrganizationId !== toOrganizationId) {
        const locks: OrganizationLock[] = [{ organizationId: fromOrganizationId, take: () => sourceRead('for_share') }];
        if (mode === 'move') {
          const to = toOrganizationId!;
          locks.push({
            organizationId: to,
            take: async () => {
              await deps.personalMembership().assertMembershipAllowedWithin(em, to, account.id);
              await shareTarget(to);
            },
          });
        }
        await lockOrganizations(locks);
      } else if (mode === 'move') {
        const to = toOrganizationId!;
        await lockOrganizations([{ organizationId: to, take: () => shareTarget(to) }]);
      }
      if (mode === 'move') await rereadRole(facts, toOrganizationId!, roleId!);
      const from = source as Awaited<ReturnType<typeof facts.organization>>;

      // 7. Phases 2 and 3 — the account, with the source's administrators
      //    when it is one of a company it leaves, then its reload (`409
      //    VERSION_CONFLICT` if it moved on). The last administrator of a
      //    company stays — except in a merge, whose source is archived.
      //    Issue #2226 — a move into the account's own Organization with
      //    another role is a role change in place, guarded as `change_role`
      //    guards one: when it takes the account off *Administrator*, the
      //    Organization's administrators are locked with it and counted,
      //    whether the Organization is a company or personal (it is not left,
      //    so there is no personal exemption), with no Organization lock.
      if (mode !== 'merge') {
        const stays = toOrganizationId === fromOrganizationId;
        const checked = stays || (from !== null && !from.isPersonal);
        const administrator = checked ? await facts.predefinedRoleId(fromOrganizationId, 'administrator') : null;
        const administratorRoleId = stays && roleId === administrator ? null : administrator;
        const guarded = administratorRoleId !== null && account.organizationRoleId === administratorRoleId;
        const { others, satisfied } = await lockSubjectAndAdministrators(
          entityManagerAccountRoleStore(em),
          account,
          guarded ? { organizationId: fromOrganizationId, roleId: administratorRoleId } : null,
          mode === 'move' ? { organizationId: toOrganizationId!, roleId: roleId! } : null,
        );
        if (account.deletedAt) throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
        // Issue #2234 — a concurrent identical move committed first: as step 5.
        if (satisfied) {
          return {
            result: {
              ...base(toOrganizationIsPersonal, toOrganizationId!, roleId!),
              customerAccount: await deps.toRecord(account),
              changed: false,
            },
            skipAudit: true,
          };
        }
        if (guarded && others.length === 0) {
          throw new HttpError(409, ERROR_CODES.ORG_OWNER_DEPLETION, 'The organization would be left without an administrator.');
        }
      }

      // 8a. Phase 4 — a detach's target: the account's own personal
      //     Organization, provisioned here if it has never existed
      //     (`organization.personal.provision` as a child), as its
      //     *Administrator* (owner ruling PR-3 of spec 170).
      if (detach) {
        if (!run) throw new Error('customer_account.organization.change provisions the personal organisation as a child Command; run it on the bus.');
        const personal = await deps.personalOrganizations().provisionFor(
          { em, run },
          {
            customerAccountId: account.id,
            email: account.email,
            firstName: account.firstName,
            lastName: account.lastName,
            // Only a never-provisioned Organization takes it: the system default.
            salesChannelId: null,
          },
        );
        toOrganizationId = personal.id;
        roleId = personal.administratorRoleId;
        if (fromOrganizationId === toOrganizationId && account.organizationRoleId === roleId) {
          return {
            result: {
              ...base(true, toOrganizationId, roleId),
              customerAccount: await deps.toRecord(account),
              changed: false,
            },
            skipAudit: true,
          };
        }
      }
      const to = toOrganizationId!;
      const role = roleId!;

      // 8. Organization and role in one statement: the composite foreign key
      //    refuses the previous Organization's role (170 research R-34).
      const before = { organizationId: account.organizationId, organizationRoleId: account.organizationRoleId };
      account.organizationId = to;
      account.organizationRoleId = role;
      await em.flush();
      if (before.organizationId !== to) await markAccountValuesBeforeMove(em, account.id);

      // 9. A tenant move by name: the Organization ids stay out of the audit log (D-288).
      const { stateBefore, stateAfter } = organizationMoveAuditState(before, {
        organizationId: to,
        organizationRoleId: role,
      });
      return {
        result: { ...base(from?.isPersonal === true, to, role), customerAccount: await deps.toRecord(account), changed: true },
        before: stateBefore,
        after: {
          ...stateAfter,
          mode,
          source: request.source,
          ...(input?.merge ? { mergeId: input.merge.mergeId } : {}),
        },
      };
    },
    hookData: (result): CustomerAccountOrganizationChangeHookData => ({
      customerAccountId: request.customerAccountId,
      fromOrganizationId: result.fromOrganizationId,
      toOrganizationId: result.toOrganizationId,
      fromOrganizationIsPersonal: result.fromOrganizationIsPersonal,
      toOrganizationIsPersonal: result.toOrganizationIsPersonal,
      organizationRoleId: result.organizationRoleId,
      mode: result.mode,
      source: result.source,
      mergeId: result.mergeId,
    }),
    outboxData: (result): CustomerAccountOrganizationChangeOutbox => ({
      customerAccountId: request.customerAccountId,
      fromOrganizationId: result.fromOrganizationId,
      toOrganizationId: result.toOrganizationId,
      organizationRoleId: result.organizationRoleId,
      mode: result.mode,
      source: result.source,
      organizationId: result.toOrganizationId,
    }),
    event: (result) => {
      if (!result.changed) return undefined;
      const payload: CustomerAccountOrganizationChangedEvent = {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        customerAccountId: request.customerAccountId,
        fromOrganizationId: result.fromOrganizationId,
        toOrganizationId: result.toOrganizationId,
        organizationRoleId: result.organizationRoleId,
        mode: result.mode,
        source: result.source,
        mergeId: result.mergeId,
      };
      return { eventName: CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT, payload };
    },
  };
}

/** The port's answer: the Command's result without the hook-only fields. */
export function toMembershipChangeResult(outcome: ChangeOutcome): MembershipChangeResult {
  return {
    customerAccount: outcome.customerAccount,
    fromOrganizationId: outcome.fromOrganizationId,
    toOrganizationId: outcome.toOrganizationId,
    organizationRoleId: outcome.organizationRoleId,
    mode: outcome.mode,
    changed: outcome.changed,
  };
}
