import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  MyStaffAnnouncementOpenResponse,
  MyStaffAnnouncementsListResponse,
  StaffAnnouncementAcknowledgeResponse,
  StaffAnnouncementAudienceOptions,
  StaffAnnouncementCreateBody,
  StaffAnnouncementDetail,
  StaffAnnouncementFormDefaults,
  StaffAnnouncementListResponse,
  StaffAnnouncementReportFilter,
  StaffAnnouncementReportResponse,
  StaffAnnouncementStatus,
  StaffAnnouncementUpdateBody,
} from '@endora-commerce/contracts';

/**
 * The HTTP calls of the staff-announcement screens
 * (`specs/212-staff-announcements/contracts/admin-api.md`).
 *
 * Every shape is `@endora-commerce/contracts`' — the schemas the backend
 * validates with. The routes answer bare bodies (no `{ data }` envelope).
 */

const MANAGE = '/api/v1/admin/staff-announcements';
const MINE = '/api/v1/admin/my-announcements';

/** The state filter of *My announcements* (§3, `state`). */
export type MyAnnouncementsFilter = 'all' | 'unread' | 'unacknowledged';

function query(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') qs.set(key, String(value));
  }
  const tail = qs.toString();
  return tail ? `?${tail}` : '';
}

export const staffAnnouncementsApi = {
  list(params: { status?: StaffAnnouncementStatus; limit?: number; cursor?: string }): Promise<StaffAnnouncementListResponse> {
    return apiClient.get(`${MANAGE}${query(params)}`);
  },
  formDefaults(): Promise<StaffAnnouncementFormDefaults> {
    return apiClient.get(`${MANAGE}/form-defaults`);
  },
  audienceOptions(): Promise<StaffAnnouncementAudienceOptions> {
    return apiClient.get(`${MANAGE}/audience-options`);
  },
  get(id: string): Promise<StaffAnnouncementDetail> {
    return apiClient.get(`${MANAGE}/${encodeURIComponent(id)}`);
  },
  create(body: StaffAnnouncementCreateBody): Promise<StaffAnnouncementDetail> {
    return apiClient.post(MANAGE, body);
  },
  update(id: string, body: StaffAnnouncementUpdateBody): Promise<StaffAnnouncementDetail> {
    return apiClient.patch(`${MANAGE}/${encodeURIComponent(id)}`, body);
  },
  remove(id: string, expectedVersion: number): Promise<void> {
    return apiClient.delete(`${MANAGE}/${encodeURIComponent(id)}${query({ expectedVersion })}`);
  },
  publish(id: string, expectedVersion: number): Promise<StaffAnnouncementDetail> {
    return apiClient.post(`${MANAGE}/${encodeURIComponent(id)}/publish`, { expectedVersion });
  },
  withdraw(id: string): Promise<StaffAnnouncementDetail> {
    return apiClient.post(`${MANAGE}/${encodeURIComponent(id)}/withdraw`, {});
  },
  report(id: string, filter: StaffAnnouncementReportFilter): Promise<StaffAnnouncementReportResponse> {
    return apiClient.get(`${MANAGE}/${encodeURIComponent(id)}/report${query({ filter })}`);
  },
  listMine(params: { state?: MyAnnouncementsFilter; limit?: number; cursor?: string }): Promise<MyStaffAnnouncementsListResponse> {
    return apiClient.get(`${MINE}${query(params)}`);
  },
  open(id: string): Promise<MyStaffAnnouncementOpenResponse> {
    return apiClient.post(`${MINE}/${encodeURIComponent(id)}/open`, {});
  },
  acknowledge(id: string): Promise<StaffAnnouncementAcknowledgeResponse> {
    return apiClient.post(`${MINE}/${encodeURIComponent(id)}/acknowledge`, {});
  },
};
