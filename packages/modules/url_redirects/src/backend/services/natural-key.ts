import { createHash } from 'node:crypto';
import { refusalError } from './issues.js';

/** The parts of a rule's natural key (`specs/213-url-redirects/data-model.md` §1). */
export interface NaturalKeyParts {
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: string;
  /** Normalised with its case preserved (owner ruling OD-2). */
  readonly sourcePath: string;
  readonly sourceQueryKey: string;
}

/**
 * sha256 (hex) of the canonical natural key. The init migration's `check` recomputes exactly this
 * in SQL, so the two must not drift: the parts are joined with a newline — PostgreSQL `text`
 * cannot hold the NUL the data model first named, and no part can hold a newline.
 */
export function naturalKeyHash(parts: NaturalKeyParts): string {
  const text = [parts.salesChannelId ?? '*', parts.languageCode ?? '', parts.matchType, parts.sourcePath, parts.sourceQueryKey].join('\n');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The parts of a rule's **folded** natural key: the natural key with the source case-folded. */
export interface FoldedNaturalKeyParts {
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: string;
  readonly sourcePathFolded: string;
  readonly sourceQueryKey: string;
}

/**
 * The advisory-lock key of a rule's folded natural key (research R-22 §3 step 1): the first 8 bytes,
 * as a signed bigint, of `sha256('url_redirects:nk' ‖ '\n' ‖ folded key)`, the folded key joined as
 * {@link naturalKeyHash} joins its parts. The source is folded whatever the channel's setting, so
 * case variants share a lock; a collision only serialises two unrelated writes.
 */
export function naturalKeyLockKey(parts: FoldedNaturalKeyParts): bigint {
  const folded = [parts.salesChannelId ?? '*', parts.languageCode ?? '', parts.matchType, parts.sourcePathFolded, parts.sourceQueryKey].join('\n');
  return createHash('sha256').update(`url_redirects:nk\n${folded}`, 'utf8').digest().readBigInt64BE(0);
}

/**
 * Takes one transaction-scoped advisory lock per distinct folded natural key, in ascending order of
 * the lock key so two writers never deadlock (research R-22 §3 step 1). The single-rule paths —
 * a save, a bulk enable — call it inside their write transaction, before {@link lockRules}: the
 * unique index is on the case-preserved key (owner ruling OD-2), so it cannot see two case
 * variants racing on a channel that ignores case.
 *
 * **The import and its revert do not** (T082 ruling): a file of 50 000 keys exceeds a default
 * `max_locks_per_transaction`, and every writer runs its duplicate, case-variant, limit and graph
 * re-checks under `url_redirects:rules`, which is what serialises them. These locks carry nothing
 * the import relies on.
 */
export async function lockNaturalKeys(
  em: { execute(sql: string, params: unknown[]): Promise<unknown> },
  keys: readonly FoldedNaturalKeyParts[],
): Promise<void> {
  const locks = [...new Set(keys.map(naturalKeyLockKey))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const lock of locks) await em.execute('select pg_advisory_xact_lock(?::bigint)', [lock.toString()]);
}

/** The key of the transaction-scoped lock every rule write takes before its re-check (review nit). */
export const RULES_LOCK_KEY = 'url_redirects:rules';

/**
 * How long a writer waits for {@link RULES_LOCK_KEY} (T082 ruling). An import holds it for its
 * whole apply; a writer that meets one waits this long and is then refused as retryable.
 */
export const RULES_LOCK_TIMEOUT = '5s';

/** PostgreSQL's `lock_not_available`, raised when `lock_timeout` runs out. */
const LOCK_NOT_AVAILABLE = '55P03';

/**
 * Serialises rule writes for their re-check: a transaction-scoped advisory lock. The
 * `url_redirects.case_sensitive` validator takes it too, on the settings write's transaction
 * (T136, review N6), so a rule save and a setting write turning case sensitivity off cannot both
 * pass on the state before the other.
 *
 * The wait is bounded by {@link RULES_LOCK_TIMEOUT}, set for this statement alone and put back
 * after it, so the rest of the write keeps the transaction's own timeout. A wait that runs out
 * answers `409 URL_REDIRECT_BULK_CHANGE_IN_PROGRESS`: the holders that keep the lock that long
 * are the import and its revert, and the lock does not say which one it is, so the code names a
 * change in bulk rather than an import.
 */
export async function lockRules(em: { execute(sql: string, params: unknown[]): Promise<unknown> }): Promise<void> {
  const rows = (await em.execute(`select current_setting('lock_timeout') as previous`, [])) as Array<{ previous?: string }> | undefined;
  const previous = rows?.[0]?.previous ?? '0';
  await em.execute(`select set_config('lock_timeout', ?, true)`, [RULES_LOCK_TIMEOUT]);
  try {
    await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [RULES_LOCK_KEY]);
  } catch (err) {
    if ((err as { code?: unknown }).code === LOCK_NOT_AVAILABLE) throw refusalError({ code: 'URL_REDIRECT_BULK_CHANGE_IN_PROGRESS' });
    throw err;
  }
  await em.execute(`select set_config('lock_timeout', ?, true)`, [previous]);
}
