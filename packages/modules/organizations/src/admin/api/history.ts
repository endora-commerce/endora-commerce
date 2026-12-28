import type { RecordHistoryPage } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/** One page of an Organization's change history, newest first (issue #1031). */
export function readOrganizationHistoryPage(organizationId: string, cursor: string | null): Promise<RecordHistoryPage> {
  const query = new URLSearchParams({ limit: '20', ...(cursor === null ? {} : { cursor }) });
  return apiClient.get<RecordHistoryPage>(`/api/v1/admin/organizations/${encodeURIComponent(organizationId)}/history?${query}`);
}
