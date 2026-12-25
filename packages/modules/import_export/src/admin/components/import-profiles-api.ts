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

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The header refusals, in the order their sentences are said (`contracts/seo-meta-sheet.md` §1). */
const HEADER_ISSUES = ['unknown_column', 'missing_column', 'duplicate_column'] as const;

/** The `details` entries of a refusal carrying `code`. */
function issuesWith(details: unknown, code: string): Array<Record<string, unknown>> {
  if (!Array.isArray(details)) return [];
  return details.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && entry['code'] === code);
}

/**
 * Spec 216 (coordinator rulings of 2026-12-23) — the issues of a `400 VALIDATION_FAILED` this module
 * words itself, by the issue's `code`: the server's message and `issue` stay English, so the operator's
 * sentence comes from the bundle, filled from the issues' structured fields.
 *
 * - `seo_switched_off` — a products file with SEO columns through a profile that allows them while
 *   SEO is off; names the columns.
 * - `not_utf8` — any import whose file is not UTF-8; names the first affected row and says to save
 *   the file as "CSV UTF-8".
 * - `unknown_column`, `missing_column`, `duplicate_column` — a refused header (`path: 'header'`, or the
 *   column itself), one sentence naming the columns of each kind.
 * - `empty_file`, `too_many_rows`, `verified_not_accepted` — an empty file, one over its format's
 *   limit, and a reviews file with the `verified` column (issue #3130).
 *
 * `undefined` for any other refusal.
 */
export function issueMessage(err: unknown, t: Translate): string | undefined {
  if (!(err instanceof ApiError) || err.envelope.error.code !== 'VALIDATION_FAILED') return undefined;
  const details = err.envelope.error.details;
  const columns = issuesWith(details, 'seo_switched_off').flatMap((issue) => (typeof issue['column'] === 'string' ? [issue['column']] : []));
  if (columns.length > 0) return t('error.seoSwitchedOff', { columns: columns.join(', ') });
  const notUtf8 = issuesWith(details, 'not_utf8').find((issue) => typeof issue['row'] === 'number');
  if (notUtf8 !== undefined) return t('error.notUtf8', { row: notUtf8['row'] as number });
  if (issuesWith(details, 'empty_file').length > 0) return t('error.emptyFile');
  const tooMany = issuesWith(details, 'too_many_rows').find((issue) => typeof issue['rows'] === 'number' && typeof issue['max'] === 'number');
  if (tooMany !== undefined) return t('error.tooManyRows', { rows: tooMany['rows'] as number, max: tooMany['max'] as number });
  if (issuesWith(details, 'verified_not_accepted').length > 0) return t('error.verifiedNotAccepted');
  const header = HEADER_ISSUES.flatMap((code) => {
    const named = issuesWith(details, code).flatMap((issue) =>
      typeof issue['column'] === 'string' && (issue['path'] === 'header' || issue['path'] === issue['column'])
        ? // A spreadsheet can leave cells without a name at the end of the header row.
          [issue['column'] === '' ? t('error.header.unnamed') : issue['column']]
        : [],
    );
    return named.length > 0 ? [t(`error.header.${code}`, { columns: named.join(', ') })] : [];
  });
  if (header.length > 0) return [t('error.header.lead'), ...header].join(' ');
  return undefined;
}

/** The message to show for a failed request: the module's translation of its own codes, else the server's. */
export function errorMessage(err: unknown, t: Translate, fallbackKey: string): string {
  const worded = issueMessage(err, t);
  if (worded !== undefined) return worded;
  if (err instanceof ApiError) {
    const code = err.envelope.error.code;
    // An untranslated code: the translated lead, with the server's sentence as detail.
    return TRANSLATED_ERROR_CODES.has(code) ? t(`errors.${code}`) : `${t(fallbackKey)} ${err.envelope.error.message}`;
  }
  return t(fallbackKey);
}
