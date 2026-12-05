import type { SalesRepAssignmentPort } from '@endora-commerce/contracts';
import { orgConstraintFor, orgScopeTest, type OrgScopeSource } from '@endora-commerce/platform/tenancy';

/**
 * Whether the ambient scope reaches every organization — a platform
 * administrator, or a system caller. Read from the tenant context, which the
 * host derives from the admin's role and never from the request (the Phase 4
 * probe's rule, D-3M).
 */
export const isPlatformWideScope = (): boolean => orgConstraintFor().kind === 'all';

/**
 * Whether an administrator may see an organization: every one for a
 * platform-wide scope, else the sales representative's assignments (the
 * unassigned-organization fallback included, which `canSeeOrganization`
 * answers). A caller with no admin user id sees none outside a platform-wide
 * scope.
 *
 * Shared by the negotiation routes' display reads and the negotiation Commands'
 * authority step, so the two can never disagree about who reaches what.
 * List-shaped reads, such as the branch search, use {@link adminOrganizationReach}
 * instead, which applies the same rule through the tenant scope (issue #305). A
 * disagreement would still fail safe, because the create Command checks access
 * again.
 */
export async function adminCanSeeOrganization(
  salesRepScope: Pick<SalesRepAssignmentPort, 'canSeeOrganization'>,
  adminUserId: string | null | undefined,
  organizationId: string,
  isPlatformWide: () => boolean = isPlatformWideScope,
): Promise<boolean> {
  if (isPlatformWide()) return true;
  if (!adminUserId) return false;
  return salesRepScope.canSeeOrganization(adminUserId, organizationId);
}

/**
 * {@link adminCanSeeOrganization} for many Organizations at once — follow-up to #2291 (PR B
 * item 2): the branch search judges up to 500 nodes per keystroke, and one
 * `canSeeOrganization` per node was up to 500 queries for a scoped representative.
 *
 * Resolved once, answered synchronously. The same three answers as the single-id helper: every
 * Organization for a platform-wide scope; none without an admin user id; else the request's own
 * tenant reach, through the platform's `orgScopeTest` — which, for a sales representative, is
 * the complement `organizations` derives from the very reach rule `canSeeOrganization` answers
 * (issue #305; `backend/test/integration/organizations/sales-rep-reach-property.test.ts` holds
 * the two equal for every node).
 * It loads that reach once per tenant context, memoised, and a failed load rejects: it refuses,
 * never widens.
 *
 * Call it in the request's own context, **never inside `withSystemScope`**, where every
 * Organization would be in reach.
 */
export async function adminOrganizationReach(
  adminUserId: string | null | undefined,
  options: { readonly scope?: OrgScopeSource; readonly isPlatformWide?: () => boolean } = {},
): Promise<(organizationId: string) => boolean> {
  if ((options.isPlatformWide ?? isPlatformWideScope)()) return () => true;
  if (!adminUserId) return () => false;
  return orgScopeTest(options.scope);
}
