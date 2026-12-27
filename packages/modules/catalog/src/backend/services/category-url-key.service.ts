import type { EntityManager } from '@mikro-orm/postgresql';
import { randomUUID } from 'node:crypto';
import {
  CATEGORY_URL_KEYS_PER_RUN_MAX,
  ERROR_CODES,
  categoryPath,
  categoryUrlKeySchema,
  normaliseCategoryUrlKey,
  isUuidShape,
  pickOperatorText,
  sameLanguage,
  toScopeChannel,
  type CategorySlugTakenDetails,
  type CategoryUrlKeyConflict,
  type CategoryUrlKeySource,
  type CategoryUrlKeysResponse,
  type CategoryUrlKeyTakenDetails,
  type CategoryUrlKeyWrite,
  type CategoryUrlKeyWriteOutcome,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { Category } from '../entities/category.entity.js';
import { claimFormerCategorySlugs, dropFormerCategorySlugs, moveFormerCategorySlug } from './category-former-slugs.js';
import { CategoryUpgradeSlugRename } from '../entities/category-upgrade-slug-rename.entity.js';
import { CategoryUrlKey } from '../entities/category-url-key.entity.js';
import { channelUrlFactsOf } from './channel-url-facts.js';
import { uuidArrayLiteral } from './sql-id-arrays.js';
import { resumeCategoryWriteWait } from './category-write-wait.js';
import { effectiveKeyAt, lockUrlKeys, type KeyRowLike } from './url-key.service.js';

/**
 * Feature 214 (T014; research R-3, R-7; data-model §2 – §4) — the category URL keys: the Global
 * key (`categories.slug`), the Channel key and the Channel × language key (`category_url_keys`).
 *
 * **The one writer.** Every writer of a category key — the create and update Commands, the port's
 * `setUrlKeys`, the categories file (`catalog.categories.import`), the delete Command releasing the
 * rows — goes through {@link CategoryUrlKeyService}.
 * It takes the category key namespace shared, then the advisory lock of every key it touches
 * (sorted, `lock_timeout` 5 s, the `catalog.category-url-key:` key space) and decides under them; a
 * categories file past {@link CATEGORY_URL_KEY_LOCKS_MAX} takes the namespace exclusively and no key
 * lock (review of PR #2797). Nothing else in `catalog` writes
 * `category_url_keys` or assigns `Category.slug`
 * (`backend/test/unit/catalog/category-url-key-writer-ownership.test.ts`).
 *
 * Invariants: **I-1** a key text is at most one live category's key row per channel (the exclusion
 * constraint is the backstop); **I-2** a Global key equals no other live category's Global key or
 * key row on any channel; **I-3** a key row equals no other live category's Global key; **I-4** the
 * grammar, after NFC + lower-case normalisation. Keys may be set on every sales channel — there is
 * no membership check (ruling OQ-2).
 */

export const CATEGORY_URL_KEY_LOCK_PREFIX = 'catalog.category-url-key:';

/**
 * Review of PR #2797 — the coarse advisory lock over the whole category key space. A per-key lock
 * occupies a slot of the server's shared lock table until the transaction ends, and that table holds
 * `max_locks_per_transaction` × (`max_connections` + `max_prepared_transactions`) slots, ~6 400 on a
 * stock server: a categories file locking every key in its one transaction could exhaust it ("out of
 * shared memory") and holds it against every other session meanwhile. So every writer takes this
 * lock first — **shared** before its per-key locks, or, on the bulk path (a categories file past
 * {@link CATEGORY_URL_KEY_LOCKS_MAX}), **exclusive** and then no per-key lock at all. Shared holders
 * run side by side and still serialise on their keys; the exclusive holder waits for them and they
 * for it, so a single-key write and a bulk write of one key never both pass their checks. Its text
 * cannot be a key lock's: those carry a `:` where this has the `s`.
 */
export const CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY = 'catalog.category-url-keys';

/**
 * The most key locks the categories file takes one by one in its transaction; a file whose upper
 * bound is past it takes the namespace exclusively instead (review of PR #2797).
 */
export const CATEGORY_URL_KEY_LOCKS_MAX = 64;

/**
 * How long a writer waits for the namespace: the 5 s of a key lock would refuse every admin key
 * write while a categories file runs (5 000 rows: ~15 s, SC-006 allows 30 s), so the namespace waits
 * as long as a whole file may take. The key and category locks after it keep their 5 s.
 */
const NAMESPACE_LOCK_TIMEOUT = '30s';

/** How long a writer waits for its category row lock and for each key lock. */
const KEY_LOCK_TIMEOUT = '5s';

/** The waits of one writer: the namespace's and the row and key locks'. Tests shorten them. */
interface LockTimeouts {
  namespace: string;
  key: string;
}

const DEFAULT_TIMEOUTS: LockTimeouts = { namespace: NAMESPACE_LOCK_TIMEOUT, key: KEY_LOCK_TIMEOUT };

const NAMESPACE_ISSUER = Symbol('CategoryUrlKeyNamespaceLock');

/** PostgreSQL's `lock_not_available`, raised when `lock_timeout` elapses. */
const LOCK_NOT_AVAILABLE = '55P03';

/** Whether a lock statement failed because `lock_timeout` elapsed. */
export const lockNotAvailable = (err: unknown): boolean =>
  ((err as { code?: unknown })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code) === LOCK_NOT_AVAILABLE;

/**
 * Proof that the transaction of one entity manager holds {@link CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY}
 * exclusively: only {@link lockCategoryUrlKeyNamespace} makes one, and a writer handed one for
 * another entity manager refuses, so no caller can skip the key locks without holding the namespace.
 */
export class CategoryUrlKeyNamespaceLock {
  readonly #em: EntityManager;

  constructor(issuer: typeof NAMESPACE_ISSUER, em: EntityManager) {
    if (issuer !== NAMESPACE_ISSUER) throw new Error('CategoryUrlKeyNamespaceLock: take one with lockCategoryUrlKeyNamespace.');
    this.#em = em;
  }

  /** Throws unless this lock was taken on `em`'s transaction. */
  assertHeldBy(em: EntityManager): void {
    if (this.#em !== em) throw new Error('CategoryUrlKeyNamespaceLock: the namespace was locked on another transaction.');
  }
}

/**
 * The bulk path: takes the category key namespace **exclusively**, inside the caller's transaction
 * (released when it ends). Must be the first category key lock the transaction takes — a transaction
 * already holding it shared would upgrade, and two upgrading transactions deadlock. A writer handed
 * the answer takes no per-key lock.
 */
export async function lockCategoryUrlKeyNamespace(em: EntityManager, timeout: string = NAMESPACE_LOCK_TIMEOUT): Promise<CategoryUrlKeyNamespaceLock> {
  await em.execute(`select set_config('lock_timeout', ?, true)`, [timeout]);
  try {
    await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY]);
  } catch (err) {
    // Another large file, or key writes in flight, held the namespace past the wait: the file as a
    // whole is refused (coordinator ruling on PR-6), never a 500 and never one row's error.
    if (!lockNotAvailable(err)) throw err;
    throw categoriesImportInProgress();
  }
  return new CategoryUrlKeyNamespaceLock(NAMESPACE_ISSUER, em);
}

/**
 * `409 CATEGORIES_IMPORT_IN_PROGRESS`: a categories file waited past its time for the key namespace.
 * The file is refused as a whole — the large file's own exclusive wait, and a smaller file's shared
 * wait, which the bulk import turns into this rather than one row's error.
 */
export function categoriesImportInProgress(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.CATEGORIES_IMPORT_IN_PROGRESS,
    'Another categories file is being imported, or category URL keys are being saved. Nothing from this file was imported; import it again in a moment.',
  );
}

/**
 * `409 CATEGORY_URL_KEY_WRITE_CONTENDED`: the 5 s category row lock or a key lock ran out behind
 * another save of the same category or key — `55P03` mapped here rather than reaching the envelope
 * as `500 INTERNAL`. Anything else the lock statement throws passes through unchanged.
 */
function writeContendedOr(err: unknown): unknown {
  if (!lockNotAvailable(err)) return err;
  return new HttpError(
    409,
    ERROR_CODES.CATEGORY_URL_KEY_WRITE_CONTENDED,
    "Another save of this category's URL keys is in progress; try again in a moment.",
  );
}

/**
 * Every other writer: the namespace **shared**, before the category lock and the key locks. Only an
 * exclusive holder — a categories file past {@link CATEGORY_URL_KEY_LOCKS_MAX} — makes it wait, so
 * a wait that runs out is refused `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`, which says so, rather
 * than `55P03` reaching the envelope as `500 INTERNAL`. The 5 s category and key locks after it have
 * their own code, `CATEGORY_URL_KEY_WRITE_CONTENDED`: what they wait for is another single write, not a file.
 */
async function lockNamespaceShared(em: EntityManager, timeout: string = NAMESPACE_LOCK_TIMEOUT): Promise<void> {
  await em.execute(`select set_config('lock_timeout', ?, true)`, [timeout]);
  try {
    await em.execute('select pg_advisory_xact_lock_shared(hashtextextended(?, 0))', [CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY]);
  } catch (err) {
    if (!lockNotAvailable(err)) throw err;
    throw new HttpError(
      409,
      ERROR_CODES.CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS,
      'A categories file is being imported. Saving URL keys waits for it to finish; try again in a moment.',
    );
  }
  await resumeCategoryWriteWait(em);
}

/** The key locks under a namespace already held: none when held exclusively, else each key, sorted. */
async function lockKeysUnder(
  em: EntityManager,
  keys: readonly string[],
  namespace: CategoryUrlKeyNamespaceLock | undefined,
  timeout: string = KEY_LOCK_TIMEOUT,
): Promise<void> {
  if (namespace) {
    namespace.assertHeldBy(em);
    return;
  }
  try {
    await lockUrlKeys(em, keys, CATEGORY_URL_KEY_LOCK_PREFIX, timeout);
  } catch (err) {
    throw writeContendedOr(err);
  }
  await resumeCategoryWriteWait(em);
}

/**
 * The category key locks of one write: with `namespace` (the bulk path), none — the namespace is
 * held exclusively; without, the namespace shared, then every key in sorted order (`lock_timeout`
 * 5 s). The order is always the namespace, then the category row, then the keys, so no two writers
 * wait on each other in a cycle.
 */
export async function lockCategoryUrlKeys(
  em: EntityManager,
  keys: readonly string[],
  namespace?: CategoryUrlKeyNamespaceLock,
  timeouts: LockTimeouts = DEFAULT_TIMEOUTS,
): Promise<void> {
  if (!namespace) await lockNamespaceShared(em, timeouts.namespace);
  await lockKeysUnder(em, keys, namespace, timeouts.key);
}

/** How many category ids one `$in` of a read carries: a caller may pass any number. */
export const CATEGORY_URL_KEY_READ_CHUNK = 1_000;

/** A sales channel as the writer needs it: its languages (default included) and URL facts. */
export interface CategoryKeyChannel {
  id: string;
  code: string;
  languages: string[];
  defaultLanguage: string;
  prefixDefaultLanguage: boolean;
}

/** The audit lists (data-model §6): sorted by channel id, the Channel key before its languages. */
export type CategoryKeyList = Array<{ channelId: string; languageCode: string | null; key: string }>;

/** A category's keys at one moment: the Global key and its key rows. */
export interface CategoryKeyState {
  slug: string;
  urlKeys: CategoryKeyList;
}

export interface CategoryUrlKeyCheckOptions {
  /**
   * `interactive` (an operator on a `catalog:write` route): a taken key refuses the call 409.
   * `integration` (the port, the categories file): a taken key is skipped and reported.
   */
  mode: 'interactive' | 'integration';
  /** `integration` — at most this many new keys are written per call; the rest are `limit_reached`. */
  limit?: number;
  /** The language a refusal names the holder in (the request's response language); `en` by default. */
  language?: string;
  /**
   * The bulk path (review of PR #2797): the caller's transaction holds the category key namespace
   * exclusively, so the write takes no namespace or key lock of its own. Absent: the namespace
   * shared, then the key locks.
   */
  namespace?: CategoryUrlKeyNamespaceLock;
}

/** What a key write changed, for the caller's audit and events. */
export interface CategoryUrlKeyEffects {
  changed: boolean;
  slugChanged: boolean;
  keysChanged: boolean;
  before: CategoryKeyState;
  after: CategoryKeyState;
  /** One per write, in the order given (languages in the channel's spelling, keys normalised). */
  outcomes: CategoryUrlKeyWriteOutcome[];
}

/** A normalised write: language in the channel's spelling, key normalised (or `null` = inherit). */
export type PlannedCategoryUrlKeyWrite = CategoryUrlKeyWrite;

export interface CategoryUrlKeyPlan {
  slug: string;
  rows: KeyRowLike[];
  writes: PlannedCategoryUrlKeyWrite[];
}

/** What a new category is created with, apart from its keys. */
export type CategoryInit = Omit<Partial<Category>, 'slug' | 'id'> & Pick<Category, 'id' | 'name'>;

// --- Pure helpers --------------------------------------------------------------------

/** The effective key at (C, L): the C×L row → the C row → the Global key (FR-002). */
export function effectiveCategoryKeyAt(rows: readonly KeyRowLike[], slug: string, channelId: string, languageCode: string): string {
  return effectiveKeyAt(rows, slug, channelId, languageCode);
}

/** Which level answers the effective key at (C, L). */
export function categoryKeySource(rows: readonly KeyRowLike[], channelId: string, languageCode: string): CategoryUrlKeySource {
  if (rows.some((row) => row.salesChannelId === channelId && row.languageCode != null && sameLanguage(row.languageCode, languageCode))) {
    return 'channel_language';
  }
  if (rows.some((row) => row.salesChannelId === channelId && row.languageCode == null)) return 'channel';
  return 'global';
}

/** Key rows as the audit list, sorted by channel id then language (`null` first). */
export function categoryKeyList(rows: readonly KeyRowLike[]): CategoryKeyList {
  return rows
    .map((row) => ({ channelId: row.salesChannelId, languageCode: row.languageCode, key: row.key }))
    .sort(
      (a, b) =>
        a.channelId.localeCompare(b.channelId) ||
        (a.languageCode === null ? (b.languageCode === null ? 0 : -1) : b.languageCode === null ? 1 : a.languageCode.localeCompare(b.languageCode)),
    );
}

const sameScope = (row: KeyRowLike, channelId: string, languageCode: string | null): boolean =>
  row.salesChannelId === channelId && (languageCode === null ? row.languageCode === null : row.languageCode !== null && sameLanguage(row.languageCode, languageCode));

function normalisedKey(raw: string): string {
  const key = normaliseCategoryUrlKey(raw);
  if (!categoryUrlKeySchema.safeParse(key).success) {
    throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A URL key must be lower-case words joined by hyphens, at most 160 characters.', {
      field: 'urlKey',
      key: raw,
    });
  }
  return key;
}

/**
 * Plans the Global key and the key rows after `writes`, without touching the database: normalises
 * every key and refuses one outside the grammar (`422 VALIDATION_FAILED`), a Global inherit, a
 * scope named twice, an unknown channel or a language the channel does not offer
 * (`422 SCOPE_INVALID`). Inherit removes the own key at the scope, an orphan's included (a row of a
 * language the channel no longer offers).
 */
export function planCategoryUrlKeyWrites(
  before: { slug: string; rows: readonly KeyRowLike[] },
  writes: readonly CategoryUrlKeyWrite[],
  channels: ReadonlyMap<string, CategoryKeyChannel>,
): CategoryUrlKeyPlan {
  let slug = before.slug;
  const rows: KeyRowLike[] = before.rows.map((row) => ({ ...row }));
  const planned: PlannedCategoryUrlKeyWrite[] = [];
  const seen: Array<{ channelId: string | null; languageCode: string | null }> = [];
  for (const write of writes) {
    if (seen.some((scope) => scope.channelId === write.channelId && sameLanguage(scope.languageCode, write.languageCode))) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A URL key scope is named twice in one request.', {
        field: 'channelUrlKeys',
        channelId: write.channelId,
        languageCode: write.languageCode,
      });
    }
    seen.push({ channelId: write.channelId, languageCode: write.languageCode });

    if (write.channelId === null) {
      if (write.key === null || write.languageCode !== null) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The Global URL key cannot inherit and has no language.', { field: 'slug' });
      }
      slug = normalisedKey(write.key);
      planned.push({ channelId: null, languageCode: null, key: slug });
      continue;
    }
    const channelId = write.channelId;
    const channel = channels.get(channelId);
    if (!channel) {
      throw new HttpError(422, ERROR_CODES.SCOPE_INVALID, 'There is no such sales channel.', { code: 'category', channelId, reason: 'unknown_channel' });
    }
    const key = write.key === null ? null : normalisedKey(write.key);
    const offered = write.languageCode === null ? null : channel.languages.find((code) => sameLanguage(code, write.languageCode));
    const languageCode = write.languageCode === null ? null : (offered ?? write.languageCode);
    const index = rows.findIndex((row) => sameScope(row, channelId, languageCode));
    if (key === null) {
      // Removing an own key is always allowed, an orphan's included.
      const stored = index !== -1 ? rows[index]!.languageCode : languageCode;
      if (index !== -1) rows.splice(index, 1);
      planned.push({ channelId, languageCode: stored, key: null });
      continue;
    }
    if (write.languageCode !== null && offered === undefined) {
      throw new HttpError(422, ERROR_CODES.SCOPE_INVALID, 'The sales channel does not offer this language.', {
        code: 'category',
        channelId,
        languageCode: write.languageCode,
        reason: 'language_not_offered',
      });
    }
    if (index !== -1) rows[index] = { ...rows[index]!, key };
    else rows.push({ salesChannelId: channelId, languageCode, key });
    planned.push({ channelId, languageCode, key });
  }
  return { slug, rows, writes: planned };
}

/**
 * {@link planCategoryUrlKeyWrites}, answering `null` for a write it refuses (`HttpError`: grammar,
 * scope) — for a pre-flight that leaves the refusal to the write itself. Anything else is rethrown.
 */
export function planOrNull(
  before: { slug: string; rows: readonly KeyRowLike[] },
  writes: readonly CategoryUrlKeyWrite[],
  channels: ReadonlyMap<string, CategoryKeyChannel>,
): CategoryUrlKeyPlan | null {
  try {
    return planCategoryUrlKeyWrites(before, writes, channels);
  } catch (error) {
    if (error instanceof HttpError) return null;
    throw error;
  }
}

/** A residual constraint violation is a taken key — never a 500, never the constraint's name. */
function keyViolation(err: unknown): 'slug' | 'row' | null {
  const code = (err as { code?: unknown })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code;
  if (code !== '23P01' && code !== '23505') return null;
  const text = `${(err as { message?: unknown })?.message ?? ''} ${(err as { constraint?: unknown })?.constraint ?? ''}`;
  return text.includes('categories_slug_live_unique') ? 'slug' : 'row';
}

const keyRowsOf = (rows: readonly CategoryUrlKey[]): KeyRowLike[] =>
  rows.map((row) => ({ salesChannelId: row.salesChannelId, languageCode: row.languageCode ?? null, key: row.key }));

/**
 * The category-scoped lock every key write takes **first**, before it reads anything of the category
 * (review of PR #2719, item 1): the row lock `for no key update`, under the same 5 s `lock_timeout` as
 * the key locks. Two writes of one category's keys serialise here, so the second reads what the first
 * committed (READ COMMITTED: each statement after the wait sees it) — no stale read can turn into a
 * false `409` or a lost write. `no key update` rather than `update`, so a product insert referencing
 * the category (a `key share` lock) is not blocked. A soft-delete also takes it (it updates the row),
 * so a key write waiting behind a delete reads the category as gone. The order is always this lock,
 * then the key locks — the delete's release takes them in the same order.
 */
async function lockCategory(em: EntityManager, categoryId: string, timeout: string = KEY_LOCK_TIMEOUT): Promise<void> {
  if (!isUuidShape(categoryId)) return;
  await em.execute(`select set_config('lock_timeout', ?, true)`, [timeout]);
  try {
    await em.execute(`select 1 from "categories" where "id" = ? for no key update`, [categoryId]);
  } catch (err) {
    throw writeContendedOr(err);
  }
  await resumeCategoryWriteWait(em);
}

/** The live category a key write or read targets: `404 NOT_FOUND` (the category routes' code) otherwise. */
async function liveCategory(em: EntityManager, categoryId: string): Promise<Category> {
  const category = isUuidShape(categoryId) ? await em.findOne(Category, { id: categoryId }, { refresh: true }) : null;
  if (!category || category.deletedAt) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Category not found.');
  return category;
}

interface Conflict {
  /** The write's position; `-1` for a new category's Global key. */
  index: number;
  holderId: string;
  channelId: string | null;
  languageCode: string | null;
  key: string;
}

// --- The service ---------------------------------------------------------------------

export class CategoryUrlKeyService {
  readonly #timeouts: LockTimeouts;

  /**
   * `keyLockTimeout` — how long it waits for its category row lock and each key lock (`5s` by
   * default). `namespaceLockTimeout` — how long a writer waits for the namespace held shared (a Postgres
   * interval, `30s` by default). Only tests shorten it, to reach the refusal without a 30 s wait.
   */
  constructor(options: { namespaceLockTimeout?: string; keyLockTimeout?: string } = {}) {
    this.#timeouts = {
      namespace: options.namespaceLockTimeout ?? NAMESPACE_LOCK_TIMEOUT,
      key: options.keyLockTimeout ?? KEY_LOCK_TIMEOUT,
    };
  }

  /**
   * The bulk path's exclusive namespace ({@link lockCategoryUrlKeyNamespace}), waiting at most this
   * writer's namespace timeout.
   */
  async lockNamespace(em: EntityManager): Promise<CategoryUrlKeyNamespaceLock> {
    return lockCategoryUrlKeyNamespace(em, this.#timeouts.namespace);
  }

  /**
   * The one key write, on the caller's `em` inside the caller's transaction: locks the category,
   * reads it, plans, locks the key texts, checks
   * I-1 – I-3 under the locks, writes and flushes. A taken key throws (`interactive`:
   * `409 CATEGORY_SLUG_TAKEN` when the Global key is among them, else `409 CATEGORY_URL_KEY_TAKEN`)
   * or is skipped and reported (`integration`); every other refusal throws in both modes.
   */
  async lockAndCheck(
    em: EntityManager,
    categoryId: string,
    writes: readonly CategoryUrlKeyWrite[],
    options: CategoryUrlKeyCheckOptions,
  ): Promise<CategoryUrlKeyEffects> {
    // The namespace before the category lock (review of PR #2797), so a write never holds a category
    // row while it waits for a categories file that will want that row.
    if (options.namespace) options.namespace.assertHeldBy(em);
    else {
      // Coordinator ruling on PR-6: writes that change no key take no lock at all, so an ordinary
      // edit — the editor always sends the URL key — never waits for a categories file.
      const unchanged = await this.#unchanged(em, categoryId, writes);
      if (unchanged) return unchanged;
      await lockNamespaceShared(em, this.#timeouts.namespace);
    }
    return this.#write(em, categoryId, writes, options);
  }

  /**
   * The effects of `writes` when none of them changes a key, read without any lock; `null` when one
   * does. Unlocked is safe: a write that changes nothing writes nothing, so it orders before any
   * concurrent key write — and one that reads a key changed meanwhile sees a change and locks. The
   * plan refuses exactly what the locked path refuses (grammar, scope, an unknown category).
   */
  async #unchanged(em: EntityManager, categoryId: string, writes: readonly CategoryUrlKeyWrite[]): Promise<CategoryUrlKeyEffects | null> {
    const category = await liveCategory(em, categoryId);
    const before = { slug: category.slug, rows: keyRowsOf(await em.find(CategoryUrlKey, { categoryId }, { refresh: true })) };
    const plan = planCategoryUrlKeyWrites(before, writes, await this.#channels(em));
    const state = { slug: before.slug, urlKeys: categoryKeyList(before.rows) };
    if (plan.slug !== before.slug || JSON.stringify(categoryKeyList(plan.rows)) !== JSON.stringify(state.urlKeys)) return null;
    return {
      changed: false,
      slugChanged: false,
      keysChanged: false,
      before: state,
      after: state,
      outcomes: plan.writes.map((write) => ({ ...write, written: true })),
    };
  }

  /** {@link lockAndCheck} under the namespace, which the caller holds (shared, or exclusive with `options.namespace`). */
  async #write(
    em: EntityManager,
    categoryId: string,
    writes: readonly CategoryUrlKeyWrite[],
    options: CategoryUrlKeyCheckOptions,
  ): Promise<CategoryUrlKeyEffects> {
    // command-coverage-ignore: runs only on the caller's Command `em` (create, update, url_keys.set).
    // The category lock first, then every read: the state below is what the last write committed.
    await lockCategory(em, categoryId, this.#timeouts.key);
    const category = await liveCategory(em, categoryId);
    const ownRows = await em.find(CategoryUrlKey, { categoryId }, { refresh: true });
    const channels = await this.#channels(em);
    const before = { slug: category.slug, rows: keyRowsOf(ownRows) };
    const plan = planCategoryUrlKeyWrites(before, writes, channels);

    await lockKeysUnder(em, [before.slug, plan.slug, ...before.rows.map((row) => row.key), ...plan.rows.map((row) => row.key)], options.namespace, this.#timeouts.key);
    const conflicts = await this.#conflicts(em, categoryId, before, plan.writes);

    let kept = plan.writes.map((_, index) => index);
    const outcomes: CategoryUrlKeyWriteOutcome[] = plan.writes.map((write) => ({ ...write, written: true }));
    if (options.mode === 'interactive') {
      if (conflicts.length > 0) await this.#refuse(em, conflicts, options.language);
    } else {
      const limit = options.limit ?? CATEGORY_URL_KEYS_PER_RUN_MAX;
      let fresh = 0;
      kept = [];
      plan.writes.forEach((write, index) => {
        const conflict = conflicts.find((c) => c.index === index);
        if (conflict && write.key !== null) {
          outcomes[index] = { ...write, key: write.key, written: false, issue: { kind: 'current', heldByCategoryId: conflict.holderId } };
          return;
        }
        if (write.key !== null && isNewKey(before, write)) {
          if (fresh >= limit) {
            outcomes[index] = { ...write, key: write.key, written: false, issue: { kind: 'limit_reached' } };
            return;
          }
          fresh += 1;
        }
        kept.push(index);
      });
    }
    const final =
      kept.length === plan.writes.length ? plan : planCategoryUrlKeyWrites(before, kept.map((index) => plan.writes[index]!), channels);

    for (const row of ownRows) {
      const next = final.rows.find((r) => sameScope(r, row.salesChannelId, row.languageCode ?? null));
      if (!next) em.remove(row);
      else if (next.key !== row.key) {
        row.key = next.key;
        row.updatedAt = new Date();
      }
    }
    for (const next of final.rows) {
      if (ownRows.some((row) => sameScope(next, row.salesChannelId, row.languageCode ?? null))) continue;
      em.persist(em.create(CategoryUrlKey, { id: randomUUID(), categoryId, salesChannelId: next.salesChannelId, languageCode: next.languageCode, key: next.key }));
    }
    if (final.slug !== category.slug) category.slug = final.slug;
    await this.#flush(em, final.slug);
    if (final.slug !== before.slug) await moveFormerCategorySlug(em, categoryId, before.slug, final.slug);

    const beforeState = { slug: before.slug, urlKeys: categoryKeyList(before.rows) };
    const afterState = { slug: final.slug, urlKeys: categoryKeyList(final.rows) };
    const slugChanged = beforeState.slug !== afterState.slug;
    const keysChanged = JSON.stringify(beforeState.urlKeys) !== JSON.stringify(afterState.urlKeys);
    return { changed: slugChanged || keysChanged, slugChanged, keysChanged, before: beforeState, after: afterState, outcomes };
  }

  /**
   * Ruling OQ-4a (research R-19) — a category's keys before and after `writes`, read and planned
   * with no lock and nothing written: the redirect-shadow pre-flight that runs before the write's
   * Command. `categoryId` `null` is a new category, which has no keys before and whose Global key
   * is `slug`. `null` when the write is one the Command refuses — an unknown category, a key outside
   * the grammar, a scope the channels do not offer — so the Command answers that refusal itself.
   * Not a write: the plan may differ from what the Command later writes (a key taken meanwhile).
   */
  async preview(
    em: EntityManager,
    categoryId: string | null,
    writes: readonly CategoryUrlKeyWrite[],
    slug?: string,
  ): Promise<{ before: { slug: string; rows: KeyRowLike[] } | null; after: { slug: string; rows: KeyRowLike[] }; channels: CategoryKeyChannel[] } | null> {
    let before: { slug: string; rows: KeyRowLike[] } | null = null;
    if (categoryId !== null) {
      const category = isUuidShape(categoryId) ? await em.findOne(Category, { id: categoryId, deletedAt: null }) : null;
      if (!category) return null;
      before = { slug: category.slug, rows: keyRowsOf(await em.find(CategoryUrlKey, { categoryId })) };
    }
    const channels = await this.#channels(em);
    const global = categoryId === null ? normaliseCategoryUrlKey(slug ?? '') : null;
    if (global !== null && !categoryUrlKeySchema.safeParse(global).success) return null;
    const plan = planOrNull(before ?? { slug: global ?? '', rows: [] }, writes, channels);
    if (plan === null) return null;
    return { before, after: { slug: plan.slug, rows: plan.rows }, channels: [...channels.values()] };
  }

  /** Every sales channel as the writer reads them (ordered by code): the file's redirect-shadow pre-flight. */
  async channelList(em: EntityManager): Promise<CategoryKeyChannel[]> {
    return [...(await this.#channels(em)).values()];
  }

  /**
   * A new category with its Global key and any scoped keys, through the same checks. The Global key
   * is never skipped: a taken one refuses `409 CATEGORY_SLUG_TAKEN` in either mode.
   */
  async createCategory(
    em: EntityManager,
    init: CategoryInit,
    slug: string,
    writes: readonly CategoryUrlKeyWrite[],
    options: CategoryUrlKeyCheckOptions,
  ): Promise<{ category: Category; effects: Pick<CategoryUrlKeyEffects, 'after' | 'outcomes'> }> {
    // command-coverage-ignore: runs only on the caller's Command `em` (category.create).
    const channels = await this.#channels(em);
    const global = normalisedKey(slug);
    const plan = planCategoryUrlKeyWrites({ slug: global, rows: [] }, writes, channels);
    await lockCategoryUrlKeys(em, [plan.slug, ...plan.rows.map((row) => row.key)], options.namespace, this.#timeouts);
    const empty = { slug: '', rows: [] };
    const conflicts = await this.#conflicts(em, init.id, empty, [{ channelId: null, languageCode: null, key: plan.slug }, ...plan.writes]);
    const globalConflicts = conflicts.filter((conflict) => conflict.index === 0);
    if (globalConflicts.length > 0 || (options.mode === 'interactive' && conflicts.length > 0)) {
      await this.#refuse(em, conflicts, options.language);
    }
    // Integration mode: the Global key is free; the scoped keys go through the ordinary write.
    const category = em.create(Category, { ...init, slug: plan.slug } as Category);
    em.persist(category);
    await this.#flush(em, plan.slug);
    await claimFormerCategorySlugs(em, [plan.slug]);
    if (writes.length === 0) {
      return { category, effects: { after: { slug: plan.slug, urlKeys: [] }, outcomes: [] } };
    }
    // The namespace is held already (shared or exclusive): straight to the write.
    const effects = await this.#write(em, init.id, writes, options);
    return { category, effects: { after: effects.after, outcomes: effects.outcomes } };
  }

  /**
   * Many new categories with their Global keys only, in one pass — the categories file (feature 214,
   * T047; `contracts/csv-format.md`): normalises every key, locks them all, checks I-2 for all of
   * them under the locks in one read, and flushes once. A taken key refuses
   * `409 CATEGORY_SLUG_TAKEN` naming **every** conflict, in either mode — a category cannot exist
   * without its Global key. Two entries with one key refuse `422 VALIDATION_FAILED`. Their scoped
   * keys follow through {@link lockAndCheck}. With `options.namespace` (a file past
   * {@link CATEGORY_URL_KEY_LOCKS_MAX}) no key is locked one by one.
   */
  async createCategories(
    em: EntityManager,
    entries: ReadonlyArray<{ init: CategoryInit; slug: string }>,
    options: Pick<CategoryUrlKeyCheckOptions, 'language' | 'namespace'> = {},
  ): Promise<Category[]> {
    // command-coverage-ignore: runs only on the caller's Command `em` (catalog.categories.import).
    if (entries.length === 0) return [];
    const planned = entries.map((entry) => ({ init: entry.init, slug: normalisedKey(entry.slug) }));
    const keys = planned.map((entry) => entry.slug);
    const twice = keys.find((key, index) => keys.indexOf(key) !== index);
    if (twice !== undefined) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Two new categories cannot share one URL key.', { field: 'slug', key: twice });
    }
    await lockCategoryUrlKeys(em, keys, options.namespace, this.#timeouts);
    // I-2 for every key at once: another live category's Global key, or its key row on any channel.
    const holders = await em.execute<Array<{ key: string; id: string }>>(
      `select c."slug" as "key", c."id"::text as "id" from "categories" c where c."slug" = any(?::text[]) and c."deleted_at" is null
       union
       select k."key", k."category_id"::text from "category_url_keys" k join "categories" c on c."id" = k."category_id"
        where k."key" = any(?::text[]) and c."deleted_at" is null`,
      [uuidArrayLiteral(keys), uuidArrayLiteral(keys)],
    );
    if (holders.length > 0) {
      await this.#refuse(
        em,
        holders.map((holder) => ({ index: -1, holderId: holder.id, channelId: null, languageCode: null, key: holder.key })),
        options.language,
      );
    }
    const created = planned.map((entry) => {
      const category = em.create(Category, { ...entry.init, slug: entry.slug } as Category);
      em.persist(category);
      return category;
    });
    await this.#flush(em, keys[0]!);
    await claimFormerCategorySlugs(em, keys);
    return created;
  }

  /** The delete Command's release: every key row and former key of the category goes; answers the key rows removed. */
  async releaseAll(em: EntityManager, categoryId: string): Promise<CategoryKeyList> {
    // command-coverage-ignore: runs only on the caller's Command `em` (category.delete).
    // The same order as a key write: the namespace shared, the category lock, the read, the key locks.
    await lockNamespaceShared(em, this.#timeouts.namespace);
    await lockCategory(em, categoryId, this.#timeouts.key);
    await dropFormerCategorySlugs(em, categoryId);
    const rows = await em.find(CategoryUrlKey, { categoryId }, { refresh: true });
    if (rows.length === 0) return [];
    await lockKeysUnder(em, rows.map((row) => row.key), undefined, this.#timeouts.key);
    const released = categoryKeyList(keyRowsOf(rows));
    for (const row of rows) em.remove(row);
    await em.flush();
    return released;
  }

  /** `GET /api/v1/admin/catalog/categories/:id/url-keys` — the admin read (admin-api §1). */
  async read(em: EntityManager, categoryId: string): Promise<CategoryUrlKeysResponse['data']> {
    const category = await liveCategory(em, categoryId);
    const rows = keyRowsOf(await em.find(CategoryUrlKey, { categoryId }, { refresh: true }));
    const channels = [...(await this.#channels(em)).values()];
    const byId = new Map(channels.map((channel) => [channel.id, channel]));
    const effective: CategoryUrlKeysResponse['data']['effective'] = [];
    for (const channel of channels) {
      for (const languageCode of channel.languages) {
        const key = effectiveKeyAt(rows, category.slug, channel.id, languageCode);
        effective.push({
          channelId: channel.id,
          channelCode: channel.code,
          languageCode,
          key,
          source: categoryKeySource(rows, channel.id, languageCode),
          path: categoryPath({ key, languageCode, channel: channelUrlFactsOf(channel) }),
        });
      }
    }
    const channelKeys = categoryKeyList(rows).map((row) => {
      const channel = byId.get(row.channelId);
      const applies = row.languageCode === null || (channel?.languages.some((code) => sameLanguage(code, row.languageCode)) ?? false);
      return { ...row, applies };
    });
    const renames = await em.find(CategoryUpgradeSlugRename, { categoryId }, { orderBy: { renamedAt: 'asc', id: 'asc' }, refresh: true });
    // The other category of a tie, as it is now (coordinator ruling Q1, 2026-12-21): a deleted one —
    // soft, or removed outright — keeps only its id, and the panel's warning says it is gone.
    const tieIds = [...new Set(renames.flatMap((rename) => (rename.tie && rename.tieCategoryId ? [rename.tieCategoryId] : [])))];
    const tied =
      tieIds.length === 0
        ? new Map<string, Category>()
        : new Map(
            (await em.find(Category, { id: { $in: tieIds }, deletedAt: null }, { fields: ['id', 'name', 'slug'], refresh: true })).map(
              (other) => [other.id, other] as const,
            ),
          );
    const upgradeRenames = renames.map((rename) => {
      const tieWithId = rename.tie ? rename.tieCategoryId : null;
      const other = tieWithId ? tied.get(tieWithId) : undefined;
      const legacyRedirect = rename.legacyRedirect && rename.legacyRedirectDisabledAt == null;
      return {
        id: rename.id,
        oldSlug: rename.oldSlug,
        newSlug: rename.newSlug,
        renamedAt: new Date(rename.renamedAt).toISOString(),
        reason: rename.reason,
        tie: rename.tie,
        tieWith: tieWithId ? { categoryId: tieWithId, category: other ? { name: { ...other.name }, slug: other.slug } : null } : null,
        legacyRedirect,
        legacyRedirectPaths: legacyRedirect
          ? channels.map((channel) => {
              const key = effectiveKeyAt(rows, category.slug, channel.id, channel.defaultLanguage);
              return {
                channelId: channel.id,
                languageCode: channel.defaultLanguage,
                path: categoryPath({ key, languageCode: channel.defaultLanguage, channel: channelUrlFactsOf(channel) }),
              };
            })
          : [],
        // FR-030 — when an operator switched it off, and whether that switch-off can be undone.
        legacyRedirectDisabledAt: rename.legacyRedirectDisabledAt ? new Date(rename.legacyRedirectDisabledAt).toISOString() : null,
        legacyRedirectUndoable: !legacyRedirect && rename.legacyRedirectRevert != null,
      };
    });
    return { globalKey: category.slug, channelKeys, effective, upgradeRenames };
  }

  /**
   * `catalogCategoryReadPort.effectiveUrlKeys` — per live category of `categoryIds`, its effective
   * key at every language the channel offers. An unknown channel answers an empty map. Reads in
   * chunks of {@link CATEGORY_URL_KEY_READ_CHUNK} ids, so no `$in` grows with the caller's list.
   */
  async effectiveKeysFor(em: EntityManager, categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>> {
    const out = new Map<string, Map<string, string>>();
    const ids = [...new Set(categoryIds)];
    if (ids.length === 0) return out;
    const channel = (await this.#channels(em)).get(channelId);
    if (!channel) return out;
    for (let start = 0; start < ids.length; start += CATEGORY_URL_KEY_READ_CHUNK) {
      const chunk = ids.slice(start, start + CATEGORY_URL_KEY_READ_CHUNK);
      const categories = await em.find(Category, { id: { $in: chunk }, deletedAt: null }, { fields: ['id', 'slug'] });
      if (categories.length === 0) continue;
      const rows = await em.find(CategoryUrlKey, { categoryId: { $in: categories.map((c) => c.id) }, salesChannelId: channelId });
      const byCategory = new Map<string, CategoryUrlKey[]>();
      for (const row of rows) byCategory.set(row.categoryId, [...(byCategory.get(row.categoryId) ?? []), row]);
      for (const category of categories) {
        const own = keyRowsOf(byCategory.get(category.id) ?? []);
        out.set(category.id, new Map(channel.languages.map((languageCode) => [languageCode, effectiveKeyAt(own, category.slug, channelId, languageCode)])));
      }
    }
    return out;
  }

  async #channels(em: EntityManager): Promise<Map<string, CategoryKeyChannel>> {
    const channels = await em.find(SalesChannel, {}, { orderBy: { code: 'asc' }, refresh: true });
    return new Map(
      channels.map((channel) => [
        channel.id,
        {
          id: channel.id,
          code: channel.code,
          languages: [...toScopeChannel(channel).languages],
          defaultLanguage: channel.defaultLanguage,
          prefixDefaultLanguage: channel.prefixDefaultLanguage,
        },
      ]),
    );
  }

  /** Under the locks: the keys each write newly gives the category, against every other live category. */
  async #conflicts(
    em: EntityManager,
    categoryId: string,
    before: { slug: string; rows: readonly KeyRowLike[] },
    writes: readonly PlannedCategoryUrlKeyWrite[],
  ): Promise<Conflict[]> {
    const out: Conflict[] = [];
    for (const [index, write] of writes.entries()) {
      if (write.key === null) continue;
      const scope = { index, channelId: write.channelId, languageCode: write.languageCode, key: write.key };
      if (write.channelId === null) {
        if (write.key === before.slug) continue;
        // I-2: another live category's Global key, or its key row on any channel.
        const holders = await em.execute<Array<{ id: string }>>(
          `select c."id"::text as "id" from "categories" c where c."slug" = ? and c."id" <> ? and c."deleted_at" is null
           union
           select k."category_id"::text from "category_url_keys" k join "categories" c on c."id" = k."category_id"
            where k."key" = ? and k."category_id" <> ? and c."deleted_at" is null`,
          [write.key, categoryId, write.key, categoryId],
        );
        for (const holder of holders) out.push({ ...scope, holderId: holder.id });
        continue;
      }
      if (before.rows.some((row) => row.salesChannelId === write.channelId && row.key === write.key)) continue;
      // I-1: another live category's key row on this channel; I-3: another live category's Global key.
      const holders = await em.execute<Array<{ id: string }>>(
        `select k."category_id"::text as "id" from "category_url_keys" k join "categories" c on c."id" = k."category_id"
          where k."sales_channel_id" = ? and k."key" = ? and k."category_id" <> ? and c."deleted_at" is null
         union
         select c."id"::text from "categories" c where c."slug" = ? and c."id" <> ? and c."deleted_at" is null`,
        [write.channelId, write.key, categoryId, write.key, categoryId],
      );
      for (const holder of holders) out.push({ ...scope, holderId: holder.id });
    }
    return out;
  }

  async #refuse(em: EntityManager, conflicts: readonly Conflict[], language = 'en'): Promise<never> {
    const holders = await em.find(Category, { id: { $in: [...new Set(conflicts.map((c) => c.holderId))] } }, { fields: ['id', 'name', 'slug'] });
    const names = new Map(holders.map((holder) => [holder.id, pickOperatorText(holder.name, language, null) || holder.slug]));
    const details: CategoryUrlKeyConflict[] = conflicts.map((conflict) => ({
      channelId: conflict.channelId,
      languageCode: conflict.languageCode,
      key: conflict.key,
      heldByCategoryId: conflict.holderId,
      heldByCategoryName: names.get(conflict.holderId) ?? conflict.holderId,
    }));
    const global = conflicts.find((conflict) => conflict.channelId === null);
    if (global) {
      const body: CategorySlugTakenDetails = { slug: global.key, conflicts: details };
      throw new HttpError(409, ERROR_CODES.CATEGORY_SLUG_TAKEN, 'This URL key is used by another category.', body);
    }
    const body: CategoryUrlKeyTakenDetails = { conflicts: details };
    throw new HttpError(409, ERROR_CODES.CATEGORY_URL_KEY_TAKEN, 'This URL key is used by another category on this sales channel.', body);
  }

  /** Flushes; a residual constraint violation (a race the locks did not see) is a taken key, holder unknown. */
  async #flush(em: EntityManager, slug: string): Promise<void> {
    // command-coverage-ignore: flushes only the caller's Command `em` (create, update, delete, url_keys.set).
    try {
      await em.flush();
    } catch (err) {
      const kind = keyViolation(err);
      if (kind === 'slug') throw new HttpError(409, ERROR_CODES.CATEGORY_SLUG_TAKEN, 'This URL key is used by another category.', { slug, conflicts: [] });
      if (kind === 'row') throw new HttpError(409, ERROR_CODES.CATEGORY_URL_KEY_TAKEN, 'This URL key is used by another category on this sales channel.', { conflicts: [] });
      throw err;
    }
  }
}

/** Whether `write` gives the category a key it did not have at that scope (the per-run limit counts these). */
function isNewKey(before: { slug: string; rows: readonly KeyRowLike[] }, write: PlannedCategoryUrlKeyWrite): boolean {
  if (write.channelId === null) return write.key !== before.slug;
  const row = before.rows.find((r) => sameScope(r, write.channelId!, write.languageCode));
  return row?.key !== write.key;
}
