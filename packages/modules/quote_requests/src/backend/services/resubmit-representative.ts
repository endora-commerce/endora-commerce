import type { SalesRepAssignmentPort } from '@endora-commerce/contracts';
import type { QuoteRequest } from '../entities/quote-request.entity.js';
import type { AssigneeEligibility } from './assignee-eligibility.js';

export interface ResubmitRepresentativeDeps {
  readonly assigneeEligibility: AssigneeEligibility;
  readonly salesRepAssignment: Pick<SalesRepAssignmentPort, 'listForOrganization'>;
}

/**
 * Who handles the request a customer raises with *Submit again*: the assignee of the request it is
 * submitted from, while they may still be assigned to a request of that Organization
 * (`assignee-eligibility.ts`) — so the customer keeps the person they were talking to.
 *
 * `null`, the request unassigned as any other submission, when the source had nobody, when that
 * person may no longer handle it, and when the Organization has a representative of its own who may
 * and the source was handled by somebody else: the request is then theirs to take, as any other submission of that Organization. A module that routes
 * submissions by a rule of its own does it in a `beforeCommit` hook, whose `assign` replaces this.
 */
export async function representativeKeptOnResubmit(
  deps: ResubmitRepresentativeDeps,
  source: Pick<QuoteRequest, 'organizationId' | 'assignedAdminUserId'>,
): Promise<string | null> {
  const previous = source.assignedAdminUserId ?? null;
  if (previous === null) return null;
  if (!(await deps.assigneeEligibility(previous, source.organizationId))) return null;
  const representatives = await deps.salesRepAssignment.listForOrganization(source.organizationId);
  if (representatives.some(({ adminUserId }) => adminUserId === previous)) return previous;
  for (const { adminUserId } of representatives) {
    if (await deps.assigneeEligibility(adminUserId, source.organizationId)) return null;
  }
  return previous;
}
