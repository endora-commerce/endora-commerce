import type {
  AdminJoinRequestListQuery,
  AdminJoinRequestListResponse,
  AdminJoinRequestView,
  JoinRequestPlacementList,
} from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * The operator's join-request queue (`specs/191-membership-join-requests/`
 * `contracts/admin-api.md` §2), as the queue page and the Organization detail
 * call it. The API answers only requests whose target the operator reaches.
 */
const BASE = '/api/v1/admin/organization-join-requests';

export type JoinRequestListFilter = Partial<Pick<AdminJoinRequestListQuery, 'state' | 'routing' | 'organizationId' | 'sort' | 'page' | 'pageSize'>>;

export const joinRequestsApi = {
  async list(filter: JoinRequestListFilter = {}): Promise<AdminJoinRequestListResponse> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filter)) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    }
    const search = params.toString();
    return apiClient.get<AdminJoinRequestListResponse>(search.length > 0 ? `${BASE}?${search}` : BASE);
  },

  async get(id: string): Promise<AdminJoinRequestView> {
    return (await apiClient.get<{ data: AdminJoinRequestView }>(`${BASE}/${id}`)).data;
  },

  async placements(id: string, q?: string): Promise<JoinRequestPlacementList> {
    const search = q ? `?q=${encodeURIComponent(q)}` : '';
    return (await apiClient.get<{ data: JoinRequestPlacementList }>(`${BASE}/${id}/placements${search}`)).data;
  },

  async approve(
    id: string,
    body: { expectedVersion: number; placementOrganizationId?: string; organizationRoleId?: string },
  ): Promise<AdminJoinRequestView> {
    return (await apiClient.post<{ data: AdminJoinRequestView }>(`${BASE}/${id}/approve`, body)).data;
  },

  async reject(id: string, body: { expectedVersion: number; reason?: string }): Promise<AdminJoinRequestView> {
    return (await apiClient.post<{ data: AdminJoinRequestView }>(`${BASE}/${id}/reject`, body)).data;
  },
};
