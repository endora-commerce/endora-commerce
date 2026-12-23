import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  AdminFilterLandingPage,
  AdminFilterLandingPageListResponse,
  CreateFilterLandingPageRequest,
  FilterableLandingAttributesResponse,
  FilterLandingPageCategoriesResponse,
  FilterLandingPageChannelsResponse,
  FilterLandingPageState,
  FilterLandingPageValidateRequest,
  FilterLandingPageValidateResponse,
  UpdateFilterLandingPageRequest,
} from '@endora-commerce/contracts';

/**
 * The reads and writes of the landing page screens (`specs/218-filter-landing-pages/contracts/admin-api.md`
 * §2). Every write is one Command on the server; nothing here retries.
 *
 * Channels, categories and attributes come from this module's own reads, so an operator needs only
 * its two permissions.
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

export type LandingChannel = FilterLandingPageChannelsResponse['data'][number];
export type LandingCategory = FilterLandingPageCategoriesResponse['data'][number];

/** Every channel, inactive ones included, with its languages in its own order. */
export async function listChannels(): Promise<LandingChannel[]> {
  return (await apiClient.get<FilterLandingPageChannelsResponse>(`${BASE}/sales-channels`)).data;
}

/** The catalogue's categories, flat. */
export async function listCategories(): Promise<LandingCategory[]> {
  return (await apiClient.get<FilterLandingPageCategoriesResponse>(`${BASE}/categories`)).data;
}
