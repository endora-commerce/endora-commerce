/**
 * The editor API's client — `specs/206-module-translation-overrides/contracts/http-api.md`
 * § *Admin — the editor*. Every shape is the WP-1 contract's
 * (`@endora-commerce/contracts`, `translation-overrides.ts`); the routes are
 * WP-3's (#2419) and `GET /api/v1/admin/i18n/languages` is WP-2's (#2418).
 *
 * One function per route, so a screen test mocks this file rather than the
 * transport.
 */
import type { z } from 'zod';
import type {
  ListTranslationsResponse,
  PutTranslationOverrideBody,
  PutTranslationOverrideResponseSchema,
  TranslationEntry,
  TranslationLanguageEntry,
  TranslationOverrideIdentity,
  TranslationSummaryResponseSchema,
  TranslationSurface,
} from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { buildListQuery, type ListQueryState } from './lib/editor-model.js';

const BASE = '/api/v1/admin/i18n';

export type TranslationList = ListTranslationsResponse['data'];
export type TranslationSummary = z.infer<typeof TranslationSummaryResponseSchema>['data'];
export type TranslationSaveResult = z.infer<typeof PutTranslationOverrideResponseSchema>['data'];

export interface TranslationKeyRef {
  readonly surface: TranslationSurface;
  readonly namespace: string;
  readonly key: string;
}

/** A body on a `DELETE`: the client's `delete` takes none, so it rides in `init`. */
function jsonBody(body: unknown): RequestInit {
  return { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
}

export async function listTranslations(state: ListQueryState): Promise<TranslationList> {
  const res = await apiClient.get<ListTranslationsResponse>(`${BASE}/translations?${buildListQuery(state)}`);
  return res.data;
}

export async function getTranslationEntry(query: TranslationKeyRef & { readonly scope: string }): Promise<TranslationEntry> {
  const params = new URLSearchParams({
    surface: query.surface,
    namespace: query.namespace,
    key: query.key,
    scope: query.scope,
  });
  const res = await apiClient.get<{ data: TranslationEntry }>(`${BASE}/translations/entry?${params.toString()}`);
  return res.data;
}

export async function getTranslationSummary(): Promise<TranslationSummary> {
  const res = await apiClient.get<{ data: TranslationSummary }>(`${BASE}/translations/summary`);
  return res.data;
}

export async function listTranslationLanguages(): Promise<TranslationLanguageEntry[]> {
  const res = await apiClient.get<{ data: TranslationLanguageEntry[] }>(`${BASE}/languages`);
  return res.data;
}

/** `i18n.translation_override.set`. */
export async function putTranslationOverride(body: PutTranslationOverrideBody): Promise<TranslationSaveResult> {
  const res = await apiClient.put<{ data: TranslationSaveResult }>(`${BASE}/translations/override`, body);
  return res.data;
}

/** `.reverted` at instance scope, `.reset` at a channel. */
export async function deleteTranslationOverride(body: TranslationOverrideIdentity & { readonly revision: number }): Promise<void> {
  await apiClient.delete<void>(`${BASE}/translations/override`, jsonBody(body));
}

/** `.reviewed` — a `base_changed` override is current again. */
export async function reviewTranslationOverride(body: TranslationOverrideIdentity & { readonly revision: number }): Promise<void> {
  await apiClient.post<void>(`${BASE}/translations/override/review`, body);
}

/** `.deleted` — only for an `orphaned` override. */
export async function deleteTranslationOrphan(body: TranslationOverrideIdentity): Promise<void> {
  await apiClient.delete<void>(`${BASE}/translations/orphan`, jsonBody(body));
}
