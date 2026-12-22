import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  AdminFilterLandingPage,
  AdminFilterLandingPageListResponse,
  CreateFilterLandingPageRequest,
  FilterableLandingAttributesResponse,
  FilterLandingPageState,
  FilterLandingPageValidateRequest,
  FilterLandingPageValidateResponse,
  SalesChannelDetail,
  SalesChannelListResponse,
  UpdateFilterLandingPageRequest,
} from '@endora-commerce/contracts';

/**
 * The reads and writes of the landing page screens (`specs/218-filter-landing-pages/contracts/admin-api.md`
 * §2). Every write is one Command on the server; nothing here retries.
 *
 * The channel list and a channel's languages are the sales-channel administration's reads, which
 * is why the module's permissions advise `sales_channels:read` beside `catalog:read`; the category
 * picker reads the catalogue's tree.
 */
const BASE = '/api/v1/admin/filter-landing-pages';

/** The filters of `GET /filter-landing-pages`, as the list sends them. Empty values are left out. */
export interface LandingPageListParams {
  readonly salesChannelId?: string;
  readonly categoryId?: string;
  readonly state?: FilterLandingPageState | '';
  readonly isActive?: string;
  readonly languageMissing?: string;
  readonly q?: string;
  readonly limit: number;
  readonly cursor?: string | null;
}

export function listLandingPages(params: LandingPageListParams): Promise<AdminFilterLandingPageListResponse> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    query.set(key, String(value));
  }
  return apiClient.get<AdminFilterLandingPageListResponse>(`${BASE}?${query.toString()}`);
}

export async function getLandingPage(id: string): Promise<AdminFilterLandingPage> {
  return (await apiClient.get<{ data: AdminFilterLandingPage }>(`${BASE}/${encodeURIComponent(id)}`)).data;
}

export async function createLandingPage(body: CreateFilterLandingPageRequest): Promise<AdminFilterLandingPage> {
  return (await apiClient.post<{ data: AdminFilterLandingPage }>(BASE, body)).data;
}

export async function updateLandingPage(id: string, body: UpdateFilterLandingPageRequest): Promise<AdminFilterLandingPage> {
  return (await apiClient.put<{ data: AdminFilterLandingPage }>(`${BASE}/${encodeURIComponent(id)}`, body)).data;
}

export async function deleteLandingPage(id: string): Promise<void> {
  await apiClient.delete<unknown>(`${BASE}/${encodeURIComponent(id)}`);
}

/** The live check: writes nothing. The editor leaves the Page Builder documents out of it. */
export async function validateLandingPage(
  body: FilterLandingPageValidateRequest,
  signal?: AbortSignal,
): Promise<FilterLandingPageValidateResponse['data']> {
  const init = signal === undefined ? undefined : { signal };
  return (await apiClient.post<FilterLandingPageValidateResponse>(`${BASE}/validate`, body, init)).data;
}

export type FilterableAttribute = FilterableLandingAttributesResponse['data'][number];

/** The value-based filterable attributes, labelled in `language`. */
export async function listFilterableAttributes(language: string): Promise<FilterableAttribute[]> {
  return (await apiClient.get<FilterableLandingAttributesResponse>(`${BASE}/filterable-attributes?language=${encodeURIComponent(language)}`)).data;
}

/** What the screens read of a sales channel. */
export type LandingChannelSummary = Pick<SalesChannelListResponse['items'][number], 'id' | 'code' | 'name' | 'active' | 'defaultLanguage'>;

/** Every channel, inactive ones included: a page may sit on a channel that was switched off. */
export async function listChannels(): Promise<LandingChannelSummary[]> {
  return (await apiClient.get<SalesChannelListResponse>('/api/v1/admin/sales-channels?pageSize=200&activeOnly=false')).items;
}

/** One channel's languages, in its own order. */
export async function getChannel(code: string): Promise<SalesChannelDetail> {
  return apiClient.get<SalesChannelDetail>(`/api/v1/admin/sales-channels/${encodeURIComponent(code)}`);
}

/** A category as the screens name it. */
export interface LandingCategory {
  readonly id: string;
  readonly name: Record<string, string>;
  readonly slug: string;
}

/** The catalogue's categories, flat. */
export async function listCategories(): Promise<LandingCategory[]> {
  return (await apiClient.get<{ data: LandingCategory[] }>('/api/v1/admin/catalog/categories')).data;
}
