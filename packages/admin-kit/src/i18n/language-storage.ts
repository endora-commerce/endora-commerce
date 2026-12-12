// Typed I/O against the Admin UI i18n endpoints — feature 019 /
// contracts/admin-http.md. No UI here; just the contract calls.
//
// Both endpoints return the project-standard `{ data: ... }` envelope
// (packages/contracts/src/envelopes.ts) — these helpers unwrap it so
// the SPA's TranslationProvider receives the bare payload.

import { apiClient } from '../lib/api-client.js';
import type {
  GetBundlesResponse,
  TranslationLanguage,
  TranslationLanguageEntry,
} from '@endora-commerce/contracts';

/**
 * The bundle of any enabled translation language (spec 206). For a language
 * no module ships it holds the operator's overrides only; the provider's
 * English fallback bundle answers the rest.
 */
export async function getBundles(
  language: TranslationLanguage,
): Promise<GetBundlesResponse> {
  const res = await apiClient.get<{ data: GetBundlesResponse }>(
    `/api/v1/admin/i18n/bundles?language=${encodeURIComponent(language)}`,
  );
  return res.data;
}

/**
 * Hot-reload translations: re-reads every module's on-disk i18n bundles into
 * the DB (feature: i18n reload). The caller should refresh the page afterwards
 * so the new strings are fetched.
 */
export async function reloadBundles(): Promise<{
  installed: number;
  skipped: number;
  failed: number;
}> {
  const res = await apiClient.post<{
    data: { installed: number; skipped: number; failed: number };
  }>('/api/v1/admin/i18n/reload', {});
  return res.data;
}

export async function setPreferredLanguage(
  preferredLanguage: TranslationLanguage | null,
): Promise<{ preferredLanguage: TranslationLanguage | null }> {
  const body: { preferredLanguage: TranslationLanguage | null } = { preferredLanguage };
  const res = await apiClient.patch<{
    data: { preferredLanguage: TranslationLanguage | null };
  }>('/api/v1/admin/me/preferred-language', body);
  return res.data;
}

/**
 * The languages an administrator may choose — every enabled translation
 * language with its own name and how much of the interface it covers
 * (`GET /api/v1/admin/i18n/languages`, spec 206 FR-013).
 */
export async function getTranslationLanguages(): Promise<TranslationLanguageEntry[]> {
  const res = await apiClient.get<{ data: TranslationLanguageEntry[] }>('/api/v1/admin/i18n/languages');
  return res.data;
}
