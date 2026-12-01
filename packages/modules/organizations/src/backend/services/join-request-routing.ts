import type { OrganizationJoinRequestOperatorReason, OrganizationJoinRequestRouting } from '@endora-commerce/contracts';

/**
 * Who decides a join request (`specs/191-membership-join-requests/` research
 * R-12, FR-064, FR-065) — computed once, at `submit`, and stored on the
 * request; never recomputed (the `related_payers` `request-routing.ts`
 * precedent: a decider list that shifts under a request is a request nobody
 * owns) — save when an Organization merge moves the request to another
 * target, whose structure step routes it again (architect verdict A2). Pure.
 *
 * - the setting says `operator` → the operator (`setting`);
 * - the target is not `active` (blocked, rejected, awaiting verification) →
 *   the operator (`target_not_active`);
 * - the target has no active Administrator → the operator
 *   (`no_active_administrator`);
 * - otherwise the target's administrators.
 */
export interface JoinRequestRoutingInput {
  /** `organizations.join_requests.decided_by`. */
  readonly decidedBy: 'organization_administrators' | 'operator';
  readonly targetStatus: string;
  readonly activeAdministratorCount: number;
}

export interface JoinRequestRoute {
  readonly routing: OrganizationJoinRequestRouting;
  readonly operatorReason: OrganizationJoinRequestOperatorReason | null;
}

export function routeJoinRequest(input: JoinRequestRoutingInput): JoinRequestRoute {
  if (input.decidedBy === 'operator') return { routing: 'operator', operatorReason: 'setting' };
  if (input.targetStatus !== 'active') return { routing: 'operator', operatorReason: 'target_not_active' };
  if (input.activeAdministratorCount < 1) return { routing: 'operator', operatorReason: 'no_active_administrator' };
  return { routing: 'organization_administrators', operatorReason: null };
}
