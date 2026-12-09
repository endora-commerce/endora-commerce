import {
  AdminSearchCapabilitySchema,
  AdminSearchConfigurationViewSchema,
  AdminSearchResponseSchema,
  type AdminSearchCapability,
  type AdminSearchConfigurationView,
  type AdminSearchResponse,
  type TranslationLanguage,
  type UpdateAdminSearchConfigurationRequest,
  supportedLanguageOf,
} from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * `admin_search`'s screens' reads and writes (`specs/150-admin-global-search/`
 * contracts/admin-search-api.md), every answer parsed with the contract it
 * was sent under.
 *
 * Each takes the admin language, which may be any enabled translation language
 * (spec 206), and asks in the shipped language it falls back to — the set these
 * endpoints answer in.
 */
const BASE = '/api/v1/admin/global-search';

function shipped(language: TranslationLanguage): string {
  return encodeURIComponent(supportedLanguageOf(language));
}

export async function getConfiguration(language: TranslationLanguage): Promise<AdminSearchConfigurationView> {
  const res = await apiClient.get<{ data: unknown }>(`${BASE}/configuration?language=${shipped(language)}`);
  return AdminSearchConfigurationViewSchema.parse(res.data);
}

export async function putConfiguration(
  language: TranslationLanguage,
  request: UpdateAdminSearchConfigurationRequest,
): Promise<AdminSearchConfigurationView> {
  const res = await apiClient.put<{ data: unknown }>(
    `${BASE}/configuration?language=${shipped(language)}`,
    request,
  );
  return AdminSearchConfigurationViewSchema.parse(res.data);
}

export async function getCapability(language: TranslationLanguage): Promise<AdminSearchCapability> {
  const res = await apiClient.get<{ data: unknown }>(`${BASE}/capability?language=${shipped(language)}`);
  return AdminSearchCapabilitySchema.parse(res.data);
}

export async function searchRecords(
  query: { q: string; language: TranslationLanguage; limit: number; entityType?: string | null },
  signal?: AbortSignal,
): Promise<AdminSearchResponse> {
  const params = new URLSearchParams({
    q: query.q,
    language: supportedLanguageOf(query.language),
    limit: String(query.limit),
  });
  if (query.entityType) params.set('entityTypes', query.entityType);
  const res = await apiClient.get<unknown>(`${BASE}?${params.toString()}`, signal ? { signal } : {});
  return AdminSearchResponseSchema.parse(res);
}
