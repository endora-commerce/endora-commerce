import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  UrlRedirectBulkBody,
  UrlRedirectChannelStatus,
  UrlRedirectCreateBody,
  UrlRedirectImportRevertResult,
  UrlRedirectImportSummary,
  UrlRedirectNotFoundEntry,
  UrlRedirectNotFoundListResponse,
  UrlRedirectRule,
  UrlRedirectTargetEntityTypeListResponse,
  UrlRedirectUpdateBody,
  UrlRedirectValidateBody,
  UrlRedirectValidateResponse,
} from '@endora-commerce/contracts';

/**
 * The reads and writes of `url_redirects`' admin screens (`specs/213-url-redirects/contracts/admin-api.md`
 * §1 and §4). Every write is one Command on the server; nothing here retries.
 */
const BASE = '/api/v1/admin/url-redirects';

/** The filters and sort of `GET /rules`, as the list screen sends them. Empty values are left out. */
export interface RuleListParams {
  readonly channelId?: string;
  readonly languageCode?: string;
  readonly matchType?: string;
  readonly origin?: string;
  readonly statusCode?: string;
  readonly enabled?: string;
  readonly health?: string;
  readonly q?: string;
  readonly sort: 'source' | 'hits' | 'lastHitAt' | 'createdAt';
  readonly order: 'asc' | 'desc';
  readonly limit: number;
  readonly cursor?: string | null;
}

export interface RuleListPage {
  readonly data: UrlRedirectRule[];
  readonly nextCursor: string | null;
}

export function listRules(params: RuleListParams): Promise<RuleListPage> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    query.set(key, String(value));
  }
  return apiClient.get<RuleListPage>(`${BASE}/rules?${query.toString()}`);
}

export async function getRule(id: string): Promise<UrlRedirectRule> {
  return (await apiClient.get<{ data: UrlRedirectRule }>(`${BASE}/rules/${encodeURIComponent(id)}`)).data;
}

export async function createRule(body: UrlRedirectCreateBody): Promise<UrlRedirectRule> {
  return (await apiClient.post<{ data: UrlRedirectRule }>(`${BASE}/rules`, body)).data;
}

export async function updateRule(id: string, body: UrlRedirectUpdateBody): Promise<UrlRedirectRule> {
  return (await apiClient.patch<{ data: UrlRedirectRule }>(`${BASE}/rules/${encodeURIComponent(id)}`, body)).data;
}

export async function deleteRule(id: string): Promise<void> {
  await apiClient.delete<unknown>(`${BASE}/rules/${encodeURIComponent(id)}`);
}

export async function bulkRules(body: UrlRedirectBulkBody): Promise<{ affected: number }> {
  return (await apiClient.post<{ data: { affected: number } }>(`${BASE}/rules/bulk`, body)).data;
}

export async function validateRule(body: UrlRedirectValidateBody, signal?: AbortSignal): Promise<UrlRedirectValidateResponse> {
  const init = signal === undefined ? undefined : { signal };
  return (await apiClient.post<{ data: UrlRedirectValidateResponse }>(`${BASE}/rules/validate`, body, init)).data;
}

/** Per channel, the last compile — also the channel list every screen of the module offers. */
export async function listChannelStatus(): Promise<UrlRedirectChannelStatus[]> {
  return (await apiClient.get<{ data: UrlRedirectChannelStatus[] }>(`${BASE}/channels`)).data;
}

/** The entity types a rule's entity target may name: those registered by present modules, ordered (T157). */
export async function listTargetEntityTypes(): Promise<string[]> {
  return (await apiClient.get<UrlRedirectTargetEntityTypeListResponse>(`${BASE}/target-entity-types`)).data.map((entry) => entry.entityType);
}

/** The applied imports, newest first (`contracts/admin-api.md` §2). */
export async function listImports(): Promise<UrlRedirectImportSummary[]> {
  return (await apiClient.get<{ data: UrlRedirectImportSummary[] }>(`${BASE}/imports`)).data;
}

/** Undoes an applied import: one `url_redirect.import.revert` Command. */
export async function revertImport(id: string): Promise<UrlRedirectImportRevertResult> {
  return (await apiClient.post<{ data: UrlRedirectImportRevertResult }>(`${BASE}/imports/${encodeURIComponent(id)}/revert`, {})).data;
}

/** The query of `GET /not-found`, as the not-found log sends it (`contracts/admin-api.md` §3). */
export interface NotFoundListParams {
  readonly channelId: string;
  readonly sort: 'hits' | 'lastSeenAt';
  readonly includeDismissed: boolean;
  readonly limit: number;
  readonly cursor?: string | null;
}

/** One channel's not-found entries, a page at a time, with the paths dropped over the last day. */
export function listNotFound(params: NotFoundListParams): Promise<UrlRedirectNotFoundListResponse> {
  const query = new URLSearchParams({ channelId: params.channelId, sort: params.sort, limit: String(params.limit) });
  if (params.includeDismissed) query.set('includeDismissed', 'true');
  if (params.cursor) query.set('cursor', params.cursor);
  return apiClient.get<UrlRedirectNotFoundListResponse>(`${BASE}/not-found?${query.toString()}`);
}

/** Dismisses a not-found entry: one `url_redirect.not_found.dismiss` Command. */
export async function dismissNotFound(id: string): Promise<UrlRedirectNotFoundEntry> {
  return (await apiClient.post<{ data: UrlRedirectNotFoundEntry }>(`${BASE}/not-found/${encodeURIComponent(id)}/dismiss`, {})).data;
}
