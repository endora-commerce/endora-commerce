import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  UrlRedirectBulkBody,
  UrlRedirectBulkResponse,
  UrlRedirectBulkValidateBody,
  UrlRedirectBulkValidateResponse,
  UrlRedirectChannelStatus,
  UrlRedirectCreateBody,
  UrlRedirectImportRevertResult,
  UrlRedirectImportSummary,
  UrlRedirectIssue,
  UrlRedirectNotFoundEntry,
  UrlRedirectNotFoundListResponse,
  UrlRedirectOperationListResponse,
  UrlRedirectOperationUndoResponse,
  UrlRedirectRule,
  UrlRedirectSimulateResponse,
  UrlRedirectTargetEntityTypeListResponse,
  UrlRedirectTestRun,
  UrlRedirectTestRunDetail,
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

/** A delete answers the bulk deletion its undo runs on (`operationId`); enable and disable answer `null`. */
export async function bulkRules(body: UrlRedirectBulkBody): Promise<UrlRedirectBulkResponse> {
  return (await apiClient.post<{ data: UrlRedirectBulkResponse }>(`${BASE}/rules/bulk`, body)).data;
}

/** How long a confirmation waits for {@link removalWarnings}: the check only warns, so it never keeps the question away. */
const REMOVAL_CHECK_MS = 5000;

/** What switching off or deleting these rules would leave behind; `null` when the check gave no answer in time. */
export async function removalWarnings(body: UrlRedirectBulkValidateBody): Promise<UrlRedirectIssue[] | null> {
  try {
    const init = { signal: AbortSignal.timeout(REMOVAL_CHECK_MS) };
    return (await apiClient.post<{ data: UrlRedirectBulkValidateResponse }>(`${BASE}/rules/bulk/validate`, body, init)).data.warnings;
  } catch {
    return null;
  }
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

/** The bulk deletions that can still be undone, newest first (`contracts/admin-api.md` §2a). */
export function listOperations(params: { readonly limit: number; readonly cursor?: string | null }): Promise<UrlRedirectOperationListResponse> {
  const query = new URLSearchParams({ limit: String(params.limit) });
  if (params.cursor !== undefined && params.cursor !== null) query.set('cursor', params.cursor);
  return apiClient.get<UrlRedirectOperationListResponse>(`${BASE}/operations?${query.toString()}`);
}

/** Restores what a bulk deletion can still restore: one `url_redirect.operation.undo` Command. */
export async function undoOperation(id: string): Promise<UrlRedirectOperationUndoResponse> {
  return (await apiClient.post<{ data: UrlRedirectOperationUndoResponse }>(`${BASE}/operations/${encodeURIComponent(id)}/undo`, {})).data;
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

/** The tester's list as the operator gave it: pasted lines or a CSV text, parsed by the server. */
export interface TesterListBody {
  readonly channelId: string;
  readonly csv: string;
}

/** Checks the list against the channel's rules: a read, answered inline (`contracts/admin-api.md` §4). */
export async function simulateTest(body: TesterListBody): Promise<UrlRedirectSimulateResponse['data']> {
  return (await apiClient.post<UrlRedirectSimulateResponse>(`${BASE}/test-runs/simulate`, body)).data;
}

/** Starts a live run against a storefront: one `url_redirect.test_run.create` Command. */
export async function startLiveTest(body: TesterListBody & { readonly baseUrl: string }): Promise<UrlRedirectTestRun> {
  return (await apiClient.post<{ data: UrlRedirectTestRun }>(`${BASE}/test-runs/live`, body)).data;
}

/** A live run and the first `limit` of its rows. */
export async function getTestRun(id: string, limit: number): Promise<UrlRedirectTestRunDetail> {
  return (await apiClient.get<{ data: UrlRedirectTestRunDetail }>(`${BASE}/test-runs/${encodeURIComponent(id)}?limit=${limit}`)).data;
}

/** Cancels a live run: one `url_redirect.test_run.cancel` Command. */
export async function cancelTestRun(id: string): Promise<UrlRedirectTestRun> {
  return (await apiClient.post<{ data: UrlRedirectTestRun }>(`${BASE}/test-runs/${encodeURIComponent(id)}/cancel`, {})).data;
}

/** The address of a live run's results file, every cell written through `csvCell` by the server. */
export function testRunResultsPath(id: string): string {
  return `${BASE}/test-runs/${encodeURIComponent(id)}/results.csv`;
}
