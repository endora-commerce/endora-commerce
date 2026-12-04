// `customer_accounts`' membership move — the `membershipPort` of
// `specs/191-membership-join-requests/contracts/membership-port.md`, with the
// `merge` mode of `specs/192-organization-merge/contracts/membership-merge-mode.md`.
//
// `specs/192-organization-merge/` (T068 – T070) published the move
// (`changeOrganization`, `changeCommand`) in the modes `move` and `merge`;
// 191 WP-1 (#1831) widened the same surface with `detachToPersonal` and the
// mode `detach_to_personal`.

import type { z } from 'zod';
import { aggregateCommandSourceSchema } from './aggregate-ports.js';
import type { CustomerAccountRecord } from './customer-accounts.js';

/**
 * A code, never prose: who or what asked for the move (191 research R-7). It
 * **is** `specs/186-aggregate-ports/`' caller source schema — one regex, so an
 * integration's module id fits both.
 */
export const membershipChangeSourceSchema = aggregateCommandSourceSchema;
export type MembershipChangeSource = z.infer<typeof membershipChangeSourceSchema>;

/** Core writes these; a deployment may write its own code. */
export const MEMBERSHIP_CHANGE_SOURCES = {
  operator: 'operator',
  joinRequest: 'join_request',
  integration: 'integration',
  /** An Organization merge moving the loser's members (`specs/192-organization-merge/`). */
  recordMerge: 'record_merge',
  /**
   * `organizations` re-binding an account written before D-178 whose
   * Organization row is missing to its own personal Organization (191
   * `contracts/membership-port.md` §5).
   */
  personalOrganizationRepair: 'personal_organization_repair',
} as const;

/**
 * The kind of move. A release may add a mode: a consumer switching on the mode
 * keeps a default branch and treats a value it does not know as a `move`. A
 * consumer reads it (the change result, the command's state, the
 * `customer_account.organization.changed` event); where a caller supplies it,
 * a widened set is already compatible, so the marker licenses nothing there
 * (`specs/conventions/contract-surface.md` § *Closed sets a consumer reads*,
 * owner ruling D-302).
 *
 * @extensible unknown values: treat it as a move.
 */
export type MembershipChangeMode = 'move' | 'detach_to_personal' | 'merge';

export interface MembershipChangeInput {
  readonly customerAccountId: string;
  readonly organizationId: string;
  /**
   * Absent: the target's predefined *Member* role, or its *Administrator*
   * when the account is the recorded owner of the personal Organization it
   * moves to — provisioning made the owner its Administrator (issue #2147).
   * Anyone else, a legacy personal Organization with no recorded owner
   * included, gets *Member*. Must be a role of `organizationId`. Required
   * with `merge`: the role map's value.
   */
  readonly organizationRoleId?: string;
  readonly source: MembershipChangeSource;
  /** Extension input for hook modules, keyed by module id (spec 176 FR-018). */
  readonly extensions?: Readonly<Record<string, unknown>>;
  /**
   * Present only for the mode `merge` (`specs/192-organization-merge/`): the
   * merge moving this account. Accepted only inside that merge's own system
   * scope while it runs from `fromOrganizationId` into `organizationId`;
   * otherwise `409 RECORD_MERGE_IN_PROGRESS`. An account already in
   * `organizationId` is not written, whatever its role: the Command answers
   * `changed: false` with no audit entry and no event (issue #2239).
   */
  readonly merge?: { readonly mergeId: string; readonly fromOrganizationId: string };
}

/**
 * The D-178 detach (191 `contracts/membership-port.md` §2): the account moves to
 * its **own** personal Organization, provisioned if it has never existed, as
 * that Organization's *Administrator* (owner ruling PR-3 of spec 170).
 */
export interface MembershipDetachInput {
  readonly customerAccountId: string;
  readonly source: MembershipChangeSource;
  /** Extension input for hook modules, keyed by module id (spec 176 FR-018). */
  readonly extensions?: Readonly<Record<string, unknown>>;
}

/** What {@link MembershipPort.changeCommand} builds the detach from. */
export type MembershipDetachCommandInput = MembershipDetachInput & { readonly mode: 'detach_to_personal' };

export interface MembershipChangeResult {
  readonly customerAccount: CustomerAccountRecord;
  readonly fromOrganizationId: string;
  readonly toOrganizationId: string;
  readonly organizationRoleId: string;
  readonly mode: MembershipChangeMode;
  /** `false` when the account already was there with that role: nothing written, nothing emitted. */
  readonly changed: boolean;
}

/** `customer_account.organization.change` as the bus runs it — hand it to `commandBus.run` or `ctx.run`. */
export interface MembershipChangeCommand {
  readonly action: 'customer_account.organization.change';
  readonly objectType: 'customer_account';
  readonly objectId: string;
  run(ctx: never): Promise<{ readonly result: MembershipChangeResult }>;
}

/**
 * Container name: `membershipPort`. Owner: `customer_accounts`.
 *
 * Moves a customer account to another Organization with its role, as one
 * audited, hookable Command (`customer_account.organization.change`). **No
 * permission is checked here** — the caller is the gate: an admin route behind
 * `customers:manage` and the reach rule, an `organizations` Command, the
 * platform's merge runner, or server code running under `withSystemScope`.
 * Never resolve it for a customer-facing route that has not decided authority
 * itself.
 *
 * The actor is the ambient one (Principle XIII); automation is told apart by
 * `source`, recorded in the audit entry. Sessions are not touched: the next
 * request resolves the new Organization.
 *
 * Refusals: `404 CUSTOMER_NOT_FOUND` (account missing, or soft-deleted outside
 * a merge), `404 NOT_FOUND` (target missing, deleted or merged; role not of the
 * target, or deleted while the move waited — issue #2234), `409 ORG_OWNER_DEPLETION` (the last active administrator leaving a
 * company — never in the mode `merge`, whose source is archived rather than
 * depleted — or, issue #2226, moved into its own Organization with a role other
 * than *Administrator*, which demotes it as `change_role` would),
 * `409 RECORD_MERGE_IN_PROGRESS` (`merge` outside its merge), `409
 * VERSION_CONFLICT` (issue #2211: another write moved the account to another
 * Organization or role while this one waited for its lock — re-read and decide
 * again), and whatever a `beforeCommit` hook vetoes with. A blocked account may
 * be moved.
 *
 * Owner off: `customer_accounts` is non-deactivatable; the gate is never closed.
 */
export interface MembershipPort {
  changeOrganization(input: MembershipChangeInput): Promise<MembershipChangeResult>;
  /**
   * The D-178 detach: to the account's own personal Organization, as its
   * *Administrator*, provisioned if absent — one Command, one entry, in the
   * mode `detach_to_personal`. An account already there is answered
   * `changed: false`.
   */
  detachToPersonal(input: MembershipDetachInput): Promise<MembershipChangeResult>;
  /** The same move or detach as a Command, for a caller that runs it as a child on its own transaction. */
  changeCommand(input: MembershipChangeInput | MembershipDetachCommandInput): MembershipChangeCommand;
}

// --- hookable action, outbox, event (191 §4) ------------------------------------

export interface CustomerAccountOrganizationChangeHookData {
  readonly customerAccountId: string;
  readonly fromOrganizationId: string;
  readonly toOrganizationId: string;
  readonly fromOrganizationIsPersonal: boolean;
  readonly toOrganizationIsPersonal: boolean;
  readonly organizationRoleId: string;
  /** A hook switching on it treats an unknown value as `move`. */
  readonly mode: MembershipChangeMode;
  readonly source: string;
  /** The merge moving the account, in the mode `merge`; `null` otherwise. */
  readonly mergeId: string | null;
}

/** `afterCommit` data: ids and codes only. `organizationId` = the destination, which the drain pins the handler to. */
export type CustomerAccountOrganizationChangeOutbox = {
  readonly customerAccountId: string;
  readonly fromOrganizationId: string;
  readonly toOrganizationId: string;
  readonly organizationRoleId: string;
  readonly mode: MembershipChangeMode;
  readonly source: string;
  readonly organizationId: string;
};

// The membership move's hookable-action ref is `CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.changeOrganization`,
// beside the account's other hookable writes in `customer-account-hooks.ts`.

export const CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT = 'customer_account.organization_changed.v1' as const;

export interface CustomerAccountOrganizationChangedEvent {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly customerAccountId: string;
  readonly fromOrganizationId: string;
  readonly toOrganizationId: string;
  readonly organizationRoleId: string;
  /** `merge` when an Organization merge moved the account (`specs/192-organization-merge/` R-5). */
  readonly mode: MembershipChangeMode;
  readonly source: string;
  readonly mergeId: string | null;
}
