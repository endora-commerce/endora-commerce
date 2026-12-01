import type { PolicyPointPlanResponse } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * `/platform/policy-points` — the read-only plan of declared policy points
 * (`specs/188-policy-points/` FR-015, `contracts/admin-and-introspection.md` §1),
 * behind `platform.modules.read`.
 */
export async function getPolicyPointPlan(): Promise<PolicyPointPlanResponse> {
  return apiClient.get<PolicyPointPlanResponse>('/api/v1/admin/policy-points');
}
