import {
  categoryUrlKeyShadowsRedirectDetailsSchema,
  categoryUrlKeysResponseSchema,
  type CategoryChannelUrlKeyWrite,
  type CategoryUrlKeyShadowsRedirectDetails,
  type CategoryUrlKeyConflict,
  type CategoryUrlKeysResponse,
  type ScopedWriteOp,
} from '@endora-commerce/contracts';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * Feature 214 (`specs/214-category-url-keys/contracts/admin-api.md` §2, §3, §3a) — the category
 * panel's URL keys: the read of `GET …/categories/:id/url-keys`, the former-spelling switch and its
 * undo (FR-030), the staged key edits as the request's `channelUrlKeys`, and a refused key in the
 * operator's words.
 *
 * The keys are written by the panel's one Save (`PATCH …/categories/:id`), never here.
 */

export type CategoryUrlKeys = CategoryUrlKeysResponse['data'];

/** The panel's staged key edits, by {@link urlKeyScopeId}. */
export type StagedUrlKeys = Readonly<Record<string, ScopedWriteOp<string>>>;

/** The scope id of the Global key — the "URL key" field, `categories.slug`. */
export const GLOBAL_URL_KEY_SCOPE = 'global';

/** One id per key scope: `global`, `<channelId>` (Channel key) or `<channelId>/<languageCode>`. */
export function urlKeyScopeId(channelId: string | null, languageCode: string | null): string {
  if (channelId === null) return GLOBAL_URL_KEY_SCOPE;
  return languageCode === null ? channelId : `${channelId}/${languageCode}`;
}

function scopeOf(scopeId: string): { channelId: string; languageCode: string | null } {
  const slash = scopeId.indexOf('/');
  return slash === -1
    ? { channelId: scopeId, languageCode: null }
    : { channelId: scopeId.slice(0, slash), languageCode: scopeId.slice(slash + 1) };
}

const categoryPath = (categoryId: string): string =>
  `/api/v1/admin/catalog/categories/${encodeURIComponent(categoryId)}`;

/** The category's keys; an answer that is not the documented shape is a failed read. */
export async function getCategoryUrlKeys(categoryId: string): Promise<CategoryUrlKeys> {
  const res = await apiClient.get<unknown>(`${categoryPath(categoryId)}/url-keys`);
  return categoryUrlKeysResponseSchema.parse(res).data;
}

/** `category.former_spelling.disable` — applies at once, outside the panel's Save (§3a). */
export async function disableFormerSpelling(categoryId: string, renameId: string): Promise<void> {
  await apiClient.post(`${categoryPath(categoryId)}/former-spellings/${encodeURIComponent(renameId)}/disable`, {});
}

/**
 * FR-030 — `category.former_spelling.disable.undo`: the old spelling redirects again, at once.
 * Refused `404 NOT_FOUND` when there is nothing to undo, `409 VERSION_CONFLICT` when the row
 * changed since the disable ({@link formerSpellingUndoRefusal}).
 */
export async function undoDisableFormerSpelling(categoryId: string, renameId: string): Promise<void> {
  await apiClient.post(`${categoryPath(categoryId)}/former-spellings/${encodeURIComponent(renameId)}/disable/undo`, {});
}

/**
 * Why an undo of a former spelling's switch-off was refused, when the answer says: `gone` — nothing
 * to undo any more (`404`), `changed` — the row changed since the disable (`409`). `null` for any
 * other failure, which the panel reports as one it can retry.
 */
export function formerSpellingUndoRefusal(err: unknown): 'gone' | 'changed' | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 404) return 'gone';
  if (err.status === 409) return 'changed';
  return null;
}

/**
 * The staged edits as `channelUrlKeys`. A key is never empty: an own key the operator emptied
 * (`empty`) inherits again, like a ticked "use the key above" (`inherit`), as `{ inherit: true }`.
 */
export function channelUrlKeysOf(staged: StagedUrlKeys): CategoryChannelUrlKeyWrite[] {
  const out: CategoryChannelUrlKeyWrite[] = [];
  for (const [scopeId, op] of Object.entries(staged)) {
    if (scopeId === GLOBAL_URL_KEY_SCOPE) continue;
    const { channelId, languageCode } = scopeOf(scopeId);
    out.push({ channelId, languageCode, key: op.op === 'set' ? op.value : { inherit: true } });
  }
  return out;
}

/**
 * The one body builder of the panel's create and update requests: the form's own fields, then
 * the staged keys as `channelUrlKeys` and — ruling OQ-4a — the keys whose redirect-rule shadowing
 * the operator confirmed, which the editor's confirmation fills after a
 * `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` ({@link redirectShadowsOf}).
 */
export function categoryWriteBody(
  base: Record<string, unknown>,
  keys: { staged?: StagedUrlKeys; confirmRedirectShadows?: readonly string[] } = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...base };
  const channelUrlKeys = keys.staged ? channelUrlKeysOf(keys.staged) : [];
  if (channelUrlKeys.length > 0) body['channelUrlKeys'] = channelUrlKeys;
  if (keys.confirmRedirectShadows && keys.confirmRedirectShadows.length > 0) {
    body['confirmRedirectShadows'] = [...keys.confirmRedirectShadows];
  }
  return body;
}

type Translate = (key: string, params?: Record<string, string>) => string;

/** The refusal codes whose `details.conflicts[]` name a cell (admin-api §3). */
const TAKEN_CODES = new Set(['CATEGORY_SLUG_TAKEN', 'CATEGORY_URL_KEY_TAKEN']);

/**
 * A refused key as one message per cell, keyed by {@link urlKeyScopeId}; each conflict's
 * `channelId`/`languageCode` is the scope of the refused write. `null` for any other answer — any
 * other 409 included, whose details have another shape — and for a taken key that names no
 * conflict (a race the writer's locks did not see): the panel then says the server's message.
 */
export function urlKeyFieldErrors(err: unknown, t: Translate): Record<string, string> | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const error = err.envelope.error as { code: string; details?: Record<string, unknown> };
  if (!TAKEN_CODES.has(error.code)) return null;
  const conflicts = error.details?.['conflicts'];
  if (!Array.isArray(conflicts) || conflicts.length === 0) return null;
  const out: Record<string, string> = {};
  for (const conflict of conflicts as CategoryUrlKeyConflict[]) {
    const scopeId = urlKeyScopeId(conflict.channelId, conflict.languageCode);
    const message = t('categories.urlKeys.error.taken', { holder: conflict.heldByCategoryName, key: conflict.key });
    out[scopeId] = out[scopeId] === undefined || out[scopeId] === message ? message : `${out[scopeId]} ${message}`;
  }
  return out;
}

/** One address of a `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`: where a URL redirects rule starts. */
export type RedirectShadow = CategoryUrlKeyShadowsRedirectDetails['shadows'][number];

/**
 * Ruling OQ-4a (`contracts/admin-api.md` §3) — the addresses of a `409
 * CATEGORY_URL_KEY_SHADOWS_REDIRECT`, each with the rule that starts there and whether it applies
 * always or only when no page is found. `null` for any other answer, and for details that are not
 * the documented shape (the panel then says the server's message).
 */
export function redirectShadowsOf(err: unknown): RedirectShadow[] | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const error = err.envelope.error as { code: string; details?: unknown };
  if (error.code !== 'CATEGORY_URL_KEY_SHADOWS_REDIRECT') return null;
  const parsed = categoryUrlKeyShadowsRedirectDetailsSchema.safeParse(error.details);
  return parsed.success && parsed.data.shadows.length > 0 ? parsed.data.shadows : null;
}
