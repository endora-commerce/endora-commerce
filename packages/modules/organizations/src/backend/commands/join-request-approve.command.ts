import { LockMode } from '@mikro-orm/core';
import {
  MEMBERSHIP_CHANGE_SOURCES,
  type CustomerAccountReadPort,
  type MembershipPort,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { Organization } from '../entities/organization.entity.js';
import { joinRequestAuditState } from '../services/organization-audit-state.js';
import { joinRequestDeciderOf, type JoinRequestPlacementService } from '../services/join-request-placement.js';
import { isReadableTreePath } from '../services/organization-tree-service.js';
import {
  JOIN_REQUEST_OBJECT_TYPE,
  deciderOf,
  joinRequestDecidedEvent,
  joinRequestHookData,
  joinRequestNotApprovable,
  joinRequestNotFound,
  joinRequestOutbox,
  lockJoinRequest,
  outcomeOf,
  transitionAudit,
  type JoinRequestOutcome,
} from './join-request-support.js';

/**
 * `organization.join_request.approve` (`specs/191-membership-join-requests/`
 * research R-28, R-29, FR-034 – FR-040, FR-100 – FR-105), on the bus
 * transaction, in this order:
 *
 * 1. the request `for update`, `pending`, at the caller's version;
 * 2. the placement's eligibility for this decider — the one function the
 *    placement routes list with (`404` when not eligible);
 * 3. the target's and the placement's Organization rows `for share`, in id
 *    order, re-read: the placement still below the target with a readable
 *    path (`404`), both `active` (`409 …_NOT_APPROVABLE` `target_not_active` /
 *    `placement_not_active`) — so a block, delete or re-parent of either
 *    commits before this re-read or waits for this commit (FR-104);
 * 4. the account live, unblocked and still in its own personal Organization
 *    (`account_unavailable` / `account_moved`);
 * 5. the child `customer_account.organization.change` (`source: 'join_request'`)
 *    — the membership Command, the only writer of the account's Organization,
 *    which resolves the role against the placement (absent: its *Member*; a
 *    role of another Organization: `404`);
 * 6. `approved`, with the placement and the granted role.
 *
 * Audit: `placement: 'target' | 'branch'` and the role id, never the
 * placement's id (R-29). Hook data and outbox carry the placement's id.
 */
export interface ApproveJoinRequestDeps {
  readonly placements: Pick<JoinRequestPlacementService, 'assertEligible'>;
  readonly accounts: () => Pick<CustomerAccountReadPort, 'findById'>;
  readonly membership: () => Pick<MembershipPort, 'changeCommand'>;
}

export interface ApproveJoinRequestInput {
  readonly requestId: string;
  readonly placementOrganizationId?: string | undefined;
  readonly organizationRoleId?: string | undefined;
  readonly expectedVersion?: number | undefined;
  /** A company administrator's route: the request must be this Organization's and routed to its administrators, else `404`. */
  readonly decidingOrganizationId?: string | undefined;
}

/**
 * The account half of an approval (steps 4 and 5) reads and moves an account
 * that lives in its personal Organization — outside a company administrator's
 * tenant reach, and the request's own registrant. The bus resolved the actor
 * before this widening, so the move is still audited as the decider's.
 */
export const JOIN_REQUEST_APPROVAL_SCOPE_REASON = 'organizations: an approval moves the request’s own registrant';

export function makeApproveJoinRequestCommand(
  deps: ApproveJoinRequestDeps,
  input: ApproveJoinRequestInput,
): Command<JoinRequestOutcome> & { readonly action: string } {
  return {
    action: 'organization.join_request.approve',
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: input.requestId,
    hookData: (outcome) => joinRequestHookData(outcome.view, outcome.salesChannelId),
    outboxData: (outcome) => joinRequestOutbox(outcome.view),
    event: (outcome) => joinRequestDecidedEvent(outcome.view),
    run: async ({ em, actor, run }) => {
      if (!run) throw new Error('organization.join_request.approve runs the membership move as a child Command; run it on the bus.');
      // 1.
      const row = await lockJoinRequest(em, input.requestId, {
        states: ['pending'],
        expectedVersion: input.expectedVersion,
        companyAdministratorsOf: input.decidingOrganizationId,
      });
      // 2.
      const eligible = await deps.placements.assertEligible(em, row, joinRequestDeciderOf(actor), input.placementOrganizationId);
      // 3.
      const ids = [...new Set([row.organizationId, eligible.id])].sort();
      const locked = new Map<string, Organization>();
      for (const id of ids) {
        const organization = await em.findOne(Organization, { id }, { lockMode: LockMode.PESSIMISTIC_READ, refresh: true });
        if (organization) locked.set(id, organization);
      }
      const target = locked.get(row.organizationId);
      const placement = locked.get(eligible.id);
      const live = (organization: Organization | undefined): organization is Organization =>
        organization !== undefined && !organization.deletedAt && !organization.mergedIntoOrganizationId;
      if (
        !live(target) ||
        !live(placement) ||
        !isReadableTreePath(placement.path, placement.id) ||
        !placement.path.startsWith(target.path)
      ) {
        throw joinRequestNotFound();
      }
      if (target.status !== 'active') throw joinRequestNotApprovable('target_not_active');
      if (placement.status !== 'active') throw joinRequestNotApprovable('placement_not_active');
      const moved = await withSystemScope(JOIN_REQUEST_APPROVAL_SCOPE_REASON, async () => {
        // 4.
        const account = await deps.accounts().findById(row.customerAccountId);
        if (!account || account.deletedAt || account.blockedAt) throw joinRequestNotApprovable('account_unavailable');
        const home = await em.findOne(Organization, { id: account.organizationId });
        if (!home || !home.isPersonal || home.personalAccountId !== account.id) throw joinRequestNotApprovable('account_moved');
        // 5. The safeguard against a cross-tenant role: the membership Command
        //    resolves `organizationRoleId` with `findRole(placement, roleId)`,
        //    which runs unscoped under this widening but looks the role up
        //    among the placement's own roles only, so it pins the role to a
        //    placement the decider is already authorised for (steps 2 and 3).
        //    A role of any other Organization is `404`.
        return (await run(
          deps.membership().changeCommand({
            customerAccountId: row.customerAccountId,
            organizationId: placement.id,
            ...(input.organizationRoleId ? { organizationRoleId: input.organizationRoleId } : {}),
            source: MEMBERSHIP_CHANGE_SOURCES.joinRequest,
          }) as unknown as Command<{ readonly organizationRoleId: string }>,
        )) as { readonly organizationRoleId: string };
      });
      // 6.
      const before = joinRequestAuditState(row);
      const decider = deciderOf(actor, 'organization_administrator');
      row.state = 'approved';
      row.placementOrganizationId = placement.id;
      row.grantedOrganizationRoleId = moved.organizationRoleId;
      row.decidedAt = new Date();
      row.decidedByKind = decider.kind;
      row.decidedById = decider.id;
      row.version += 1;
      await em.flush();
      const audit = transitionAudit(before, row, {
        organizationRoleId: moved.organizationRoleId,
        placement: placement.id === target.id ? 'target' : 'branch',
      });
      return { result: outcomeOf(row), before: audit.before, after: audit.after };
    },
  };
}
