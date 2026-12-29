import type { AdminRegistryLookupRequest, AdminRegistryLookupResponse } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * *Fetch company data* on *New organization*: what the public company
 * registries know about a tax ID, in the form's field names. Gated on the
 * create's own code, `customers:manage`.
 */
export const organizationRegistryLookupClient = {
  lookup(body: AdminRegistryLookupRequest): Promise<AdminRegistryLookupResponse> {
    return apiClient.post<AdminRegistryLookupResponse>('/api/v1/admin/organizations/registry-lookup', body);
  },
};
