import type {
  CustomerGroupListResponse,
  OrganizationMergeFieldCode,
  OrganizationMergePreview,
  OrganizationMergeView,
  RecordMergeChoice,
  RecordMergeState,
} from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * The Organization merge's admin API (`specs/192-organization-merge/`
 * `contracts/organization-merge.md` §4), as the merge screens call it.
 */
export interface OrganizationMergeStartRequest {
  readonly loserId: string;
  readonly fieldChoices: Partial<Record<OrganizationMergeFieldCode, RecordMergeChoice>>;
  readonly customFieldChoices: Readonly<Record<string, RecordMergeChoice>>;
  readonly acknowledgeIrreversible: true;
}

const MERGES = '/api/v1/admin/organization-merges';

export const organizationMergesApi = {
  async preview(survivorId: string, loserId: string): Promise<OrganizationMergePreview> {
    const res = await apiClient.post<{ data: OrganizationMergePreview }>(
      `/api/v1/admin/organizations/${survivorId}/merge-preview`,
      { loserId },
    );
    return res.data;
  },

  async start(survivorId: string, request: OrganizationMergeStartRequest): Promise<OrganizationMergeView> {
    const res = await apiClient.post<{ data: OrganizationMergeView }>(`/api/v1/admin/organizations/${survivorId}/merges`, request);
    return res.data;
  },

  async list(query: { readonly state?: RecordMergeState; readonly organizationId?: string } = {}): Promise<OrganizationMergeView[]> {
    const params = new URLSearchParams();
    if (query.state !== undefined) params.set('state', query.state);
    if (query.organizationId !== undefined) params.set('organizationId', query.organizationId);
    const search = params.toString();
    const res = await apiClient.get<{ data: OrganizationMergeView[] }>(search.length > 0 ? `${MERGES}?${search}` : MERGES);
    return res.data;
  },

  async get(mergeId: string): Promise<OrganizationMergeView> {
    const res = await apiClient.get<{ data: OrganizationMergeView }>(`${MERGES}/${mergeId}`);
    return res.data;
  },

  async resume(mergeId: string, expectedVersion: number): Promise<OrganizationMergeView> {
    const res = await apiClient.post<{ data: OrganizationMergeView }>(`${MERGES}/${mergeId}/resume`, { expectedVersion });
    return res.data;
  },

  async cancel(mergeId: string, expectedVersion: number): Promise<OrganizationMergeView> {
    const res = await apiClient.post<{ data: OrganizationMergeView }>(`${MERGES}/${mergeId}/cancel`, { expectedVersion });
    return res.data;
  },
};

/**
 * The customer groups' names by id, for the review step's customer-group row
 * (issue #2132). Read from `customer_accounts`' published admin API — the list
 * the kit's `CustomerGroupPicker` reads, small and unpaged — and never from
 * that module's code. Any failure (the module is off, the operator may not read
 * groups, the request failed) answers an empty map, and the row shows the ids.
 */
export async function customerGroupNames(): Promise<ReadonlyMap<string, string>> {
  try {
    const res = await apiClient.get<CustomerGroupListResponse>('/api/v1/admin/customer-groups');
    return new Map(res.data.map((group) => [group.id, group.name]));
  } catch {
    return new Map();
  }
}
