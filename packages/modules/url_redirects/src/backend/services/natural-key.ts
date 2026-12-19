import { createHash } from 'node:crypto';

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
 * Serialises rule writes for their re-check: a transaction-scoped advisory lock. The
 * `url_redirects.case_sensitive` validator takes it too, on the settings write's transaction
 * (T136, review N6), so a rule save and a setting write turning case sensitivity off cannot both
 * pass on the state before the other.
 */
export async function lockRules(em: { execute(sql: string, params: unknown[]): Promise<unknown> }): Promise<void> {
  await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [RULES_LOCK_KEY]);
}
