import type {
  CreateImportProfileRequest,
  ImportChannelTargetListResponse,
  ImportProfile,
  UpdateImportProfileRequest,
} from '@endora-commerce/contracts';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * The admin's reads and writes of import profiles (feature 174,
 * `contracts/import-profiles-and-csv.md` §1 and §4) and of the channel × language targets a
 * mapping row may name. Every profile route is gated `catalog:write`, and so is the channel read:
 * it is this module's own `GET …/import-export/channel-targets` (owner decision 2026-11-03), so an
 * operator who may edit a profile may pick its targets without `sales_channels:read`.
 */

const PROFILES = '/api/v1/admin/import-export/profiles';

export function listProductProfiles(): Promise<ImportProfile[]> {
  return apiClient
    .get<{ data: ImportProfile[] }>(`${PROFILES}?entity=products`)
    .then((res) => res.data);
}

export function createProfile(body: CreateImportProfileRequest): Promise<ImportProfile> {
  return apiClient.post<{ data: ImportProfile }>(PROFILES, body).then((res) => res.data);
}

export function updateProfile(id: string, body: UpdateImportProfileRequest): Promise<ImportProfile> {
  return apiClient
    .patch<{ data: ImportProfile }>(`${PROFILES}/${encodeURIComponent(id)}`, body)
    .then((res) => res.data);
}

export async function deleteProfile(id: string): Promise<void> {
  await apiClient.delete(`${PROFILES}/${encodeURIComponent(id)}`);
}

/** One channel × language a mapping row may target. */
export interface ChannelLanguageTarget {
  channelId: string;
  channelCode: string;
  /** The channel's per-language name (issue #718); may be empty in every language. */
  channelName: Readonly<Record<string, string>>;
  languageCode: string;
}

/** Every channel × each language it offers, in one read. */
export async function listChannelLanguageTargets(): Promise<ChannelLanguageTarget[]> {
  const res = await apiClient.get<ImportChannelTargetListResponse>('/api/v1/admin/import-export/channel-targets');
  return res.data.flatMap((channel) =>
    channel.languages.map((languageCode) => ({
      channelId: channel.id,
      channelCode: channel.code,
      channelName: channel.name,
      languageCode,
    })),
  );
}

/** The error codes of this module that have an operator-facing translation. */
const TRANSLATED_ERROR_CODES = new Set([
  'IMPORT_PROFILE_NAME_TAKEN',
  'IMPORT_PROFILE_NOT_FOUND',
  'IMPORT_PROFILE_REQUIRED',
]);

/**
 * Spec 216 (coordinator ruling on T032) — header issues of a `400 VALIDATION_FAILED` this module words
 * itself, by the issue's `code`: the server's message and `issue` stay English, as every header issue
 * does, so the operator's sentence comes from the bundle, naming the issues' columns.
 */
const TRANSLATED_ISSUE_CODES: Readonly<Record<string, string>> = {
  seo_switched_off: 'error.seoSwitchedOff',
};

/** The columns of the `details` entries carrying `code`, in order; empty when none does. */
function issueColumns(details: unknown, code: string): string[] {
  if (!Array.isArray(details)) return [];
  return details.flatMap((entry) => {
    const { code: entryCode, column } = (entry ?? {}) as { code?: unknown; column?: unknown };
    return entryCode === code && typeof column === 'string' ? [column] : [];
  });
}

/** The message to show for a failed request: the module's translation of its own codes, else the server's. */
export function errorMessage(
  err: unknown,
  t: (key: string, params?: Record<string, string | number>) => string,
  fallbackKey: string,
): string {
  if (err instanceof ApiError) {
    const code = err.envelope.error.code;
    if (code === 'VALIDATION_FAILED') {
      for (const [issueCode, key] of Object.entries(TRANSLATED_ISSUE_CODES)) {
        const columns = issueColumns(err.envelope.error.details, issueCode);
        if (columns.length > 0) return t(key, { columns: columns.join(', ') });
      }
    }
    // An untranslated code: the translated lead, with the server's sentence as detail.
    return TRANSLATED_ERROR_CODES.has(code) ? t(`errors.${code}`) : `${t(fallbackKey)} ${err.envelope.error.message}`;
  }
  return t(fallbackKey);
}
