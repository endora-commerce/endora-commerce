import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { isUuidShape, type SearchIndexProductsSyncedEvent } from '@endora-commerce/contracts';
import { effectiveState, enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { SYNC_BATCH_SIZE, SearchIndexLeaseLost, type SearchIndexWriteGuard } from './search-indexer.js';
import { describeSearchError, searchErrorFields } from './search-error-detail.js';

/**
 * The queued index updates of `search` (spec 202, research R-22; owner decision 2026-11-30
 * "Queue index updates").
 *
 * **Every per-product index update marks, and one drain writes.** A product create, edit,
 * archive or delete, a product membership change, a category's subtree and
 * `searchReindexPort.reindexProducts` each add the product id to a Redis sorted set
 * (`search:index_sync:pending`, score = first-mark time, `ZADD … LT` so a re-mark keeps the oldest
 * time) and return. A drain pass claims up to 500 ids at a time into an in-flight set **before**
 * reading Postgres, writes them through `SearchIndexer.syncProducts`, and removes them on success.
 * A change committed while a batch is in flight re-marks the product, so a later batch writes the
 * newer state; with one drainer at a time (the lease) and Meilisearch applying an index's tasks in
 * enqueue order, the last state read is the last state written. Nothing in a document is taken
 * from an event.
 *
 * **BullMQ is the clock, the set is the state** — the command outbox drain's shape
 * (`platform/src/commands/outbox/{drain-worker,wake}.ts`): a job scheduler ticks every 10 s, and a
 * mark enqueues one deduplicated wake (`../workers/search-index-sync-worker.ts`).
 *
 * **Without a queue connection, inline** — the shared test server and any composition that says it
 * has no queue: a mark is an immediate `syncProducts`, which is the behaviour before R-22.
 */

export const SEARCH_INDEX_SYNC_QUEUE = 'search.index_sync';
/** The one wake job id: a burst of marks costs one waiting job. */
export const SEARCH_INDEX_SYNC_WAKE_JOB_ID = 'search.index_sync.wake';
export const SEARCH_INDEX_SYNC_TICK_SCHEDULER_ID = 'search.index_sync.tick';
export const SEARCH_INDEX_SYNC_TICK_EVERY_MS = 10_000;
/** A wake waits this long, so a burst of marks lands in one pass. */
export const SEARCH_INDEX_SYNC_WAKE_DELAY_MS = 1_000;
/** At most one wake job added per this interval, per process. */
export const SEARCH_INDEX_SYNC_WAKE_THROTTLE_MS = 1_000;
export const SEARCH_INDEX_SYNC_BATCH_SIZE = SYNC_BATCH_SIZE;
export const SEARCH_INDEX_SYNC_LEASE_TTL_MS = 60_000;
export const SEARCH_INDEX_SYNC_HEARTBEAT_MS = 15_000;
/**
 * How long since the last confirmed extend a holder still trusts its lease: the TTL less one beat
 * (re-review W3), so a write started just before the cut-off still lands while the lease holds —
 * an enqueue begun at 59 s of a 60 s TTL would land after another holder could have taken it.
 */
export const SEARCH_INDEX_SYNC_LEASE_TRUST_MS = SEARCH_INDEX_SYNC_LEASE_TTL_MS - SEARCH_INDEX_SYNC_HEARTBEAT_MS;
export const SEARCH_INDEX_SYNC_ANNOUNCE_EVERY_MS = 30_000;
export const SEARCH_INDEX_SYNC_BACKOFF_FIRST_MS = 2_000;
export const SEARCH_INDEX_SYNC_BACKOFF_MAX_MS = 60_000;
/** The catch-up target (R-22 *Performance targets*): a lag above it is logged at `warn`. */
export const SEARCH_INDEX_SYNC_LAG_WARN_MS = 4 * 60_000;
export const SEARCH_INDEX_SYNC_KEY_PREFIX = 'search:index_sync:';
/**
 * The bisection backstop (review checkpoint 4): a claimed batch whose bisection finds at least
 * this many products refused **and** more than half of the batch is not a few bad documents but
 * something about all of them — nothing is quarantined, the batch goes back and the drain backs
 * off. A single refused product (a one-product batch included) is always quarantined, so one bad
 * edit never wedges the queue.
 */
export const SEARCH_INDEX_SYNC_BACKSTOP_MIN_POISONED = 2;
/** The same head failing this many passes in a row is logged with `searchIndexSyncStuck: true`. */
export const SEARCH_INDEX_SYNC_STUCK_AFTER = 5;
export const SEARCH_INDEX_SYNC_SCOPE_REASON = 'search: index sync pass';

/** A claimed or pending product id with its first-mark time. */
export interface PendingEntry {
  readonly id: string;
  readonly score: number;
}

/** The back-off after an engine fault: the attempt count and the time before which no pass runs. */
export interface SearchIndexSyncRetryState {
  readonly attempt: number;
  readonly notBefore: number;
  /** The oldest product of the batch that failed (the set's head), and how many passes in a row it failed. */
  readonly head?: string;
  readonly headFailures?: number;
}

/**
 * The state of the queued index updates. Ids only — no tenant data, no document — so the keys may
 * outlive a hard uninstall (accepted, R-22 *Module off*).
 */
export interface SearchIndexSyncStore {
  /**
   * Add the ids to pending with `at` as their first-mark time (a re-mark keeps the older time),
   * **then** record `channelId` among the changed channels — the order the end-of-pass
   * announcement relies on (R-22 item 8).
   */
  mark(productIds: readonly string[], at: number, channelId?: string): Promise<void>;
  backlog(): Promise<{ pending: number; inflight: number }>;
  oldestPendingAt(): Promise<number | null>;
  acquireLease(token: string, ttlMs: number): Promise<boolean>;
  /** Extend the lease only while `token` still holds it; `false` = lost. */
  extendLease(token: string, ttlMs: number): Promise<boolean>;
  /** Release only while `token` still holds it. */
  releaseLease(token: string): Promise<void>;
  /** Move every in-flight id back to pending with its own score; answers how many. */
  requeueInflight(): Promise<number>;
  /** Take up to `count` of the oldest pending ids into the in-flight set, scores kept. */
  claim(count: number): Promise<PendingEntry[]>;
  /** Drop the ids from the in-flight set — written — and from the poison set, should they be there. */
  complete(productIds: readonly string[]): Promise<void>;
  /**
   * Move the entries from in-flight to the **poison set** (`…poison`, score = `at`): a product the
   * index refused on its own. Not pending, so it no longer blocks the set; kept, so an operator can
   * list and retry it. Its next mark queues it again; a later successful write clears it.
   */
  quarantine(entries: readonly PendingEntry[], at: number): Promise<void>;
  /** Move the entries from in-flight back to pending, keeping the older score. */
  putBack(entries: readonly PendingEntry[]): Promise<void>;
  retryState(): Promise<SearchIndexSyncRetryState | null>;
  setRetryState(state: SearchIndexSyncRetryState): Promise<void>;
  clearRetryState(): Promise<void>;
  changedChannels(): Promise<string[]>;
  popChangedChannels(): Promise<string[]>;
  addChangedChannels(channelIds: readonly string[]): Promise<void>;
  /**
   * The index settings owe a rewrite that could not run under the lease when it was asked for
   * (`attribute.updated.v1` while a pass held it — re-review W5): `…settings_dirty`, kept until a
   * pass takes it.
   */
  markSettingsDirty(at: number): Promise<void>;
  settingsDirty(): Promise<boolean>;
  /** Read and clear the flag in one step (`GETDEL`): a mark after it is seen by the next pass. */
  takeSettingsDirty(): Promise<boolean>;
  /** Issue #2680 — {@link SearchIndexSync.categoryScope}, kept in `…category_scope` (a hash). */
  categoryScope(channelId: string): Promise<boolean | undefined>;
  recordCategoryScope(channelId: string, restricted: boolean): Promise<void>;
}

/** What a per-product index update does: mark, or (inline) write at once. */
export interface SearchIndexSync {
  readonly mode: 'queued' | 'inline';
  /**
   * The products to bring the index up to date for. `channelId` names the channel of a product
   * membership change, recorded after the ids, for the post-sync announcement.
   */
  mark(productIds: readonly string[], options?: { readonly channelId?: string }): Promise<void>;
  /**
   * Run `work` — a full reindex, or a rewrite of index settings — as the index's one writer
   * (review checkpoint 4, W3): under the drain's lease, with its heartbeat, after moving back to
   * pending what a dead pass left in flight. No drain pass writes while it runs; what is marked
   * meanwhile stays pending and drains after it (the drain is woken on release), so the newer
   * state — an eviction committed during the reindex — is the last one written.
   *
   * The lease held by a pass: retried every second for up to `waitMs` (default 0), then
   * {@link SearchIndexBusy} — the caller decides when to try again. Inline (no queue connection),
   * there is no drain to exclude and `work` runs at once.
   */
  exclusive<T>(
    reason: string,
    work: (guard: SearchIndexWriteGuard) => Promise<T>,
    options?: { readonly waitMs?: number },
  ): Promise<T>;
  /**
   * Record that the index settings owe a rewrite `exclusive` could not run (the lease stayed busy,
   * or was lost): the next drain pass applies it under its lease (re-review W5). Inline mode has no
   * drain and never defers, so there it does nothing.
   */
  markSettingsDirty(): Promise<void>;
  /**
   * Issue #2680 — whether `channelId` had any category assignment when its documents were last
   * projected, as last recorded; `undefined` when nothing was. Which categories a channel's
   * documents carry turns on it (a channel with none shows every category), so a category change
   * that finds it different from the channel's state now re-projects the whole channel. Kept beside
   * the marks: in Redis queued, in the process inline. A lost value only costs one such re-projection.
   */
  categoryScope(channelId: string): Promise<boolean | undefined>;
  /** Record {@link categoryScope} — only once the marks of the projection it describes are stored. */
  recordCategoryScope(channelId: string, restricted: boolean): Promise<void>;
  close(): Promise<void>;
}

/** The drain held the lease for longer than the caller would wait: nothing was written. */
export class SearchIndexBusy extends Error {
  constructor(
    readonly reason: string,
    readonly waitedMs: number,
  ) {
    super(
      `${reason}: the search index sync drain holds the index lease` +
        (waitedMs > 0 ? ` (waited ${waitedMs} ms)` : '') +
        '; nothing was written, try again shortly',
    );
    this.name = 'SearchIndexBusy';
  }
}

// ---------------------------------------------------------------------------
// Marking: queued and inline
// ---------------------------------------------------------------------------

/** Ids per `ZADD`: a category subtree can name thousands. */
const MARK_CHUNK = 1_000;

type ErrorLog = Pick<PlatformLogger, 'error'>;

/** Where a composition gives no logger (a test's own sync): one JSON line on stderr. */
const consoleErrorLog: ErrorLog = {
  error: (obj, msg) => console.error(JSON.stringify({ level: 'error', ...obj, msg })),
};

/**
 * Split product ids into those with the shape of a PostgreSQL `uuid` and the rest (review
 * checkpoint 4). A product id is a `uuid`: anything else names no product, would make the batch's
 * Postgres read fail for every id beside it, and has no business in a Redis key's members. The
 * rest is logged at `error` with the field `searchIndexInvalidProductIds: true` — a caller passed
 * something that is not a product id, and that is a defect to find, not a value to repair.
 */
function keepProductIds(productIds: readonly string[], log: ErrorLog, where: string): string[] {
  const valid: string[] = [];
  const invalidIds: string[] = [];
  for (const id of productIds) (typeof id === 'string' && isUuidShape(id) ? valid : invalidIds).push(id);
  if (invalidIds.length > 0) {
    log.error(
      { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, searchIndexInvalidProductIds: true, invalidIds, where },
      'search: dropped product ids that are not UUIDs; nothing was indexed for them',
    );
  }
  return valid;
}

export function createQueuedSearchIndexSync(input: {
  readonly store: SearchIndexSyncStore;
  /** Asks the drain to run soon; never rejects. Absent: the 10 s tick is the only clock. */
  readonly wake?: () => void;
  readonly close?: () => Promise<void>;
  readonly now?: () => number;
  readonly log?: ErrorLog;
  /** The lease heartbeat of {@link SearchIndexSync.exclusive}; the production one unless a test supplies its own. */
  readonly heartbeat?: (beat: () => void, everyMs: number) => () => void;
  readonly sleep?: (ms: number) => Promise<void>;
}): SearchIndexSync {
  const now = input.now ?? Date.now;
  const log = input.log ?? consoleErrorLog;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const { store } = input;
  return {
    mode: 'queued',
    async exclusive(reason, work, options) {
      const token = randomUUID();
      const started = now();
      const waitMs = Math.max(0, options?.waitMs ?? 0);
      while (!(await store.acquireLease(token, SEARCH_INDEX_SYNC_LEASE_TTL_MS))) {
        const waited = now() - started;
        if (waited >= waitMs) throw new SearchIndexBusy(reason, waited);
        await sleep(Math.min(1_000, waitMs - waited));
      }
      let lost = false;
      // As the drain pass (re-review W4): a beat skipped or failed confirms nothing, so the lease
      // is no longer trusted once the TTL less one beat has passed since the last confirmed extend.
      let confirmedAt = now();
      const guard: SearchIndexWriteGuard = {
        isLeaseLost: () => lost || now() - confirmedAt >= SEARCH_INDEX_SYNC_LEASE_TRUST_MS,
      };
      const stopHeartbeat = (input.heartbeat ?? defaultHeartbeat)(() => {
        const sentAt = now();
        store.extendLease(token, SEARCH_INDEX_SYNC_LEASE_TTL_MS).then(
          (held) => {
            if (!held) lost = true;
            else confirmedAt = Math.max(confirmedAt, sentAt);
          },
          (error: unknown) => {
            log.error(
              { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, reason, error: describeSearchError(error) },
              'search: could not extend the index lease of a full reindex; the next beat retries',
            );
          },
        );
      }, SEARCH_INDEX_SYNC_HEARTBEAT_MS);
      try {
        // Only a holder has in-flight ids, so any found now belong to a pass that died: they go
        // back to pending and drain after this work, re-reading what it may have written over.
        await store.requeueInflight();
        const value = await work(guard);
        // The reindex writes in place: one that ran past its lease may have written beside a
        // drain pass, so its result is not trusted — the caller sees a failure and runs it again.
        if (guard.isLeaseLost()) throw new SearchIndexLeaseLost();
        return value;
      } catch (error) {
        if (error instanceof Error && error.name === 'SearchIndexLeaseLost') {
          log.error(
            { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, searchIndexReindexLeaseLost: true, reason, error: describeSearchError(error) },
            'search: a full reindex lost the index lease while it ran; it stopped writing and failed — run it again',
          );
        }
        throw error;
      } finally {
        stopHeartbeat();
        await store.releaseLease(token).catch((error: unknown) => {
          log.error(
            { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, reason, error: describeSearchError(error) },
            'search: could not release the index lease of a full reindex; it expires on its TTL',
          );
        });
        // What was marked while the reindex ran drains now, not at the next 10 s tick.
        input.wake?.();
      }
    },
    async markSettingsDirty() {
      await store.markSettingsDirty(now());
      input.wake?.();
    },
    categoryScope: (channelId) => store.categoryScope(channelId),
    recordCategoryScope: (channelId, restricted) => store.recordCategoryScope(channelId, restricted),
    async mark(requested, options) {
      const productIds = keepProductIds(requested, log, 'mark');
      if (productIds.length === 0) return;
      const at = now();
      for (let i = 0; i < productIds.length; i += MARK_CHUNK) {
        const chunk = productIds.slice(i, i + MARK_CHUNK);
        const last = i + MARK_CHUNK >= productIds.length;
        // The channel goes with the last chunk, so it is recorded after every id it covers.
        await input.store.mark(chunk, at, last ? options?.channelId : undefined);
      }
      input.wake?.();
    },
    async close() {
      await input.close?.();
    },
  };
}

/**
 * No queue connection: a mark is the write itself, in batches of {@link SEARCH_INDEX_SYNC_BATCH_SIZE}.
 * A failure reaches the caller (the subscriber logs it, as before R-22), and nothing is announced:
 * the index is current before the membership change returns.
 */
export function createInlineSearchIndexSync(input: {
  readonly sync: (productIds: readonly string[]) => Promise<unknown>;
  readonly log?: ErrorLog;
}): SearchIndexSync {
  const log = input.log ?? consoleErrorLog;
  const categoryScopes = new Map<string, boolean>();
  return {
    mode: 'inline',
    async categoryScope(channelId) {
      return categoryScopes.get(channelId);
    },
    async recordCategoryScope(channelId, restricted) {
      categoryScopes.set(channelId, restricted);
    },
    async markSettingsDirty() {
      // No drain to defer to; `exclusive` runs at once here and is never busy.
    },
    async exclusive(_reason, work) {
      // No queue connection: no drain, no lease, nothing to exclude.
      return work({ isLeaseLost: () => false });
    },
    async mark(productIds) {
      const unique = [...new Set(keepProductIds(productIds, log, 'mark'))];
      for (let i = 0; i < unique.length; i += SEARCH_INDEX_SYNC_BATCH_SIZE) {
        await input.sync(unique.slice(i, i + SEARCH_INDEX_SYNC_BATCH_SIZE));
      }
    },
    async close() {
      // Nothing to close.
    },
  };
}

/** The options a wake job is added with: one id, a short delay, the id free again when done. */
export const SEARCH_INDEX_SYNC_WAKE_JOB_OPTIONS = {
  jobId: SEARCH_INDEX_SYNC_WAKE_JOB_ID,
  delay: SEARCH_INDEX_SYNC_WAKE_DELAY_MS,
  removeOnComplete: true,
  removeOnFail: true,
} as const;

/**
 * A wake that adds at most one job per second per process and never rejects. A wake dropped
 * because the job id is still active, throttled, or lost to a Redis error is harmless: the drain
 * loops until the set is empty, and the 10 s tick is the backstop.
 */
export function createThrottledWake(input: {
  readonly add: (name: string, data: Record<string, never>, options: typeof SEARCH_INDEX_SYNC_WAKE_JOB_OPTIONS) => Promise<unknown>;
  readonly now?: () => number;
  readonly log: Pick<PlatformLogger, 'warn'>;
}): () => void {
  const now = input.now ?? Date.now;
  let lastAt = Number.NEGATIVE_INFINITY;
  return () => {
    const at = now();
    if (at - lastAt < SEARCH_INDEX_SYNC_WAKE_THROTTLE_MS) return;
    lastAt = at;
    void input.add('wake', {}, SEARCH_INDEX_SYNC_WAKE_JOB_OPTIONS).catch((error: unknown) => {
      input.log.warn(
        { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, error: describeSearchError(error) },
        'search: could not wake the index sync drain; the 10 s tick runs it',
      );
    });
  };
}

/**
 * The mode a composition gets: queued where it offers a queue connection, inline where it states
 * it has none (`moduleQueueRedis` undefined — the shared test server).
 */
export function createSearchIndexSync(input: {
  readonly moduleQueueRedis: Redis | undefined;
  readonly sync: (productIds: readonly string[]) => Promise<unknown>;
  readonly log: Pick<PlatformLogger, 'warn' | 'error'>;
  /** BullMQ's key prefix, left alone in production. */
  readonly queuePrefix?: string;
  readonly keyPrefix?: string;
  /** Builds the producer queue the wake adds to; injected so this file holds no BullMQ value import. */
  readonly openQueue: (redis: Redis, prefix: string | undefined) => {
    add: (name: string, data: Record<string, never>, options: typeof SEARCH_INDEX_SYNC_WAKE_JOB_OPTIONS) => Promise<unknown>;
    close: () => Promise<void>;
  };
}): SearchIndexSync {
  const redis = input.moduleQueueRedis;
  if (redis === undefined) return createInlineSearchIndexSync({ sync: input.sync, log: input.log });
  let queue: ReturnType<typeof input.openQueue> | undefined;
  return createQueuedSearchIndexSync({
    log: input.log,
    store: createRedisSearchIndexSyncStore(redis, input.keyPrefix !== undefined ? { keyPrefix: input.keyPrefix } : {}),
    wake: createThrottledWake({
      // The producer queue is opened on the first wake, so a process that never marks opens nothing.
      add: (name, data, options) => (queue ??= input.openQueue(redis, input.queuePrefix)).add(name, data, options),
      log: input.log,
    }),
    close: async () => {
      await queue?.close();
      queue = undefined;
    },
  });
}

// ---------------------------------------------------------------------------
// The Redis store
// ---------------------------------------------------------------------------

/** Pending → in-flight, oldest first, scores kept (`KEYS`: pending, inflight; `ARGV`: count). */
const CLAIM_SCRIPT = `
local popped = redis.call('ZPOPMIN', KEYS[1], tonumber(ARGV[1]))
for i = 1, #popped, 2 do
  redis.call('ZADD', KEYS[2], popped[i + 1], popped[i])
end
return popped
`;

/** In-flight → pending for the named ids, the older score kept (`ARGV`: id, score, id, score, …). */
const PUT_BACK_SCRIPT = `
for i = 1, #ARGV, 2 do
  redis.call('ZREM', KEYS[2], ARGV[i])
  redis.call('ZADD', KEYS[1], 'LT', ARGV[i + 1], ARGV[i])
end
return #ARGV / 2
`;

/** In-flight → poison for the named ids (`KEYS`: inflight, poison; `ARGV`: at, id, id, …). */
const QUARANTINE_SCRIPT = `
for i = 2, #ARGV do
  redis.call('ZREM', KEYS[1], ARGV[i])
  redis.call('ZADD', KEYS[2], ARGV[1], ARGV[i])
end
return #ARGV - 1
`;

/** Every in-flight id back to pending, the older score kept. */
const REQUEUE_SCRIPT = `
local all = redis.call('ZRANGE', KEYS[2], 0, -1, 'WITHSCORES')
for i = 1, #all, 2 do
  redis.call('ZADD', KEYS[1], 'LT', all[i + 1], all[i])
end
redis.call('DEL', KEYS[2])
return #all / 2
`;

/** Extend the lease only while the token holds it. */
const EXTEND_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

/** Release the lease only while the token holds it. */
const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** `SPOP` of every member, as one step. */
const POP_ALL_SCRIPT = `
local all = redis.call('SMEMBERS', KEYS[1])
if #all > 0 then redis.call('DEL', KEYS[1]) end
return all
`;

export function createRedisSearchIndexSyncStore(
  redis: Redis,
  options: { readonly keyPrefix?: string } = {},
): SearchIndexSyncStore {
  const prefix = options.keyPrefix ?? SEARCH_INDEX_SYNC_KEY_PREFIX;
  const keys = {
    pending: `${prefix}pending`,
    inflight: `${prefix}inflight`,
    changedChannels: `${prefix}changed_channels`,
    lease: `${prefix}lease`,
    retryAt: `${prefix}retry_at`,
    poison: `${prefix}poison`,
    settingsDirty: `${prefix}settings_dirty`,
    categoryScope: `${prefix}category_scope`,
  };
  const toEntries = (flat: unknown): PendingEntry[] => {
    const list = flat as string[];
    const entries: PendingEntry[] = [];
    for (let i = 0; i < list.length; i += 2) entries.push({ id: list[i]!, score: Number(list[i + 1]) });
    return entries;
  };
  return {
    async mark(productIds, at, channelId) {
      if (productIds.length === 0 && channelId === undefined) return;
      const tx = redis.multi();
      if (productIds.length > 0) {
        const args: Array<string | number> = [];
        for (const id of productIds) args.push(at, id);
        tx.zadd(keys.pending, 'LT', ...args);
      }
      if (channelId !== undefined) tx.sadd(keys.changedChannels, channelId);
      const results = await tx.exec();
      for (const [error] of results ?? []) if (error) throw error;
    },
    async backlog() {
      const [pending, inflight] = await Promise.all([redis.zcard(keys.pending), redis.zcard(keys.inflight)]);
      return { pending, inflight };
    },
    async oldestPendingAt() {
      const first = await redis.zrange(keys.pending, 0, 0, 'WITHSCORES');
      return first.length < 2 ? null : Number(first[1]);
    },
    async acquireLease(token, ttlMs) {
      return (await redis.set(keys.lease, token, 'PX', ttlMs, 'NX')) === 'OK';
    },
    async extendLease(token, ttlMs) {
      return Number(await redis.eval(EXTEND_SCRIPT, 1, keys.lease, token, String(ttlMs))) === 1;
    },
    async releaseLease(token) {
      await redis.eval(RELEASE_SCRIPT, 1, keys.lease, token);
    },
    async requeueInflight() {
      return Number(await redis.eval(REQUEUE_SCRIPT, 2, keys.pending, keys.inflight));
    },
    async claim(count) {
      return toEntries(await redis.eval(CLAIM_SCRIPT, 2, keys.pending, keys.inflight, String(count)));
    },
    async complete(productIds) {
      if (productIds.length === 0) return;
      await redis.zrem(keys.inflight, ...productIds);
      // Written at last: no longer poison (a no-op for every id that never was).
      await redis.zrem(keys.poison, ...productIds);
    },
    async quarantine(entries, at) {
      if (entries.length === 0) return;
      await redis.eval(QUARANTINE_SCRIPT, 2, keys.inflight, keys.poison, String(at), ...entries.map((e) => e.id));
    },
    async putBack(entries) {
      if (entries.length === 0) return;
      const args: string[] = [];
      for (const e of entries) args.push(e.id, String(e.score));
      await redis.eval(PUT_BACK_SCRIPT, 2, keys.pending, keys.inflight, ...args);
    },
    async retryState() {
      const raw = await redis.get(keys.retryAt);
      if (raw === null) return null;
      const parsed = JSON.parse(raw) as Partial<SearchIndexSyncRetryState>;
      if (typeof parsed.attempt !== 'number' || typeof parsed.notBefore !== 'number') return null;
      // The head fields came later: a state written without them reads as a head not yet known.
      return {
        attempt: parsed.attempt,
        notBefore: parsed.notBefore,
        ...(typeof parsed.head === 'string' ? { head: parsed.head } : {}),
        ...(typeof parsed.headFailures === 'number' ? { headFailures: parsed.headFailures } : {}),
      };
    },
    async setRetryState(state) {
      // Kept past `notBefore` for the longest back-off, so the next failure still doubles it.
      await redis.set(keys.retryAt, JSON.stringify(state), 'PX', SEARCH_INDEX_SYNC_BACKOFF_MAX_MS * 10);
    },
    async clearRetryState() {
      await redis.del(keys.retryAt);
    },
    async changedChannels() {
      return redis.smembers(keys.changedChannels);
    },
    async popChangedChannels() {
      return (await redis.eval(POP_ALL_SCRIPT, 1, keys.changedChannels)) as string[];
    },
    async markSettingsDirty(at) {
      await redis.set(keys.settingsDirty, String(at));
    },
    async settingsDirty() {
      return (await redis.exists(keys.settingsDirty)) === 1;
    },
    async takeSettingsDirty() {
      return (await redis.getdel(keys.settingsDirty)) !== null;
    },
    async addChangedChannels(channelIds) {
      if (channelIds.length > 0) await redis.sadd(keys.changedChannels, ...channelIds);
    },
    async categoryScope(channelId) {
      const raw = await redis.hget(keys.categoryScope, channelId);
      return raw === null ? undefined : raw === '1';
    },
    async recordCategoryScope(channelId, restricted) {
      await redis.hset(keys.categoryScope, channelId, restricted ? '1' : '0');
    },
  };
}

// ---------------------------------------------------------------------------
// The drain pass
// ---------------------------------------------------------------------------

export interface SearchIndexSyncPassDeps {
  readonly store: SearchIndexSyncStore;
  /**
   * `SearchIndexer.syncProducts` over a fresh EntityManager, handed the pass's lease as `guard`:
   * it asks it before each enqueue and throws `SearchIndexLeaseLost` once it answers "lost".
   */
  readonly sync: (productIds: readonly string[], guard?: SearchIndexWriteGuard) => Promise<unknown>;
  /** Dispatches `search.index.products_synced`. */
  readonly emit: (event: SearchIndexProductsSyncedEvent) => void;
  readonly log: PlatformLogger;
  readonly now?: () => number;
  /** The scope a pass with work runs in; the platform system scope unless a test supplies one. */
  readonly enterScope?: <T>(reason: string, run: () => Promise<T>) => Promise<T>;
  /** Runs `beat` every `everyMs` until the answered stop is called. */
  readonly heartbeat?: (beat: () => void, everyMs: number) => () => void;
  readonly newToken?: () => string;
  readonly batchSize?: number;
  /**
   * Rewrites every channel index's settings (`SearchIndexer.refreshAttributeSettings`) under the
   * pass's lease, when a rewrite was deferred (`markSettingsDirty`). Absent: the flag stays.
   */
  readonly refreshSettings?: (guard: SearchIndexWriteGuard) => Promise<unknown>;
}

export interface SearchIndexSyncPassResult {
  /** `idle`: nothing to do; `backoff`: an engine fault is being waited out; `leased_elsewhere`: another pass drains. */
  readonly status: 'idle' | 'backoff' | 'leased_elsewhere' | 'ran';
  /** Ids settled by this pass: written, or set aside as poison. */
  readonly drained: number;
  readonly batches: number;
  readonly poisoned: number;
  /** Pending and in-flight ids left when the pass ended. */
  readonly pending: number;
  /** The age of the oldest id this pass claimed or left pending — the index's lag. */
  readonly oldestPendingAgeMs: number;
  readonly durationMs: number;
  /** The channels announced. */
  readonly channelIds: readonly string[];
}

const QUIET: Omit<SearchIndexSyncPassResult, 'status'> = {
  drained: 0,
  batches: 0,
  poisoned: 0,
  pending: 0,
  oldestPendingAgeMs: 0,
  durationMs: 0,
  channelIds: [],
};

/**
 * The production heartbeat. A beat is skipped while `search` is absent (Constitution XVII,
 * `check:entry-presence`): a timer has no caller to answer, so presence is decided before the work.
 * Skipping is safe because a skipped beat extends nothing and so can never keep a lease alive: the
 * pass counts its lease as lost once 45 s (the TTL less one beat) have gone by since the last extend that answered
 * "held" (`runSearchIndexSyncPass`), and then writes and settles nothing more. While `search` is
 * absent no other pass starts either — the worker's gates refuse the job.
 */
const defaultHeartbeat = (beat: () => void, everyMs: number): (() => void) => {
  const timer = setInterval(() => {
    if (!effectiveState.isPresent('search')) return;
    beat();
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
};

/**
 * Meilisearch's error codes (`meilisearch@0.57`, `ErrorStatusCode`) that are about one document's
 * content or the size of what was sent — the same documents refused the same way on every retry,
 * so bisecting finds the product. Every other `invalid_request` (a setting, an index, a query
 * parameter) is about the index or the call, and holds for any document.
 */
const DOCUMENT_LEVEL_CODES: ReadonlySet<string> = new Set([
  'missing_document_id',
  'invalid_document_id',
  'invalid_document_fields',
  'invalid_document_geo_field',
  'invalid_document_vectors_field',
  'document_fields_limit_reached',
  'payload_too_large',
  'malformed_payload',
]);

/** Meilisearch's error types that are the engine's own state, never a document's. */
const ENGINE_TYPES: ReadonlySet<string> = new Set(['internal', 'system', 'auth']);


/**
 * Whether a failure is **deterministic for the documents of this batch** (bisect: the same
 * products fail the same way again) or the **engine's** (put the batch back and back off: it
 * passes once the engine recovers). Review checkpoint 4, W1 / W2:
 *
 *  - deterministic — a task or an HTTP refusal whose Meilisearch code is one of
 *    {@link DOCUMENT_LEVEL_CODES}; an HTTP 413 (the batch is too large, whoever said so); a document
 *    the code could not build (`SearchDocumentBuildFailed`); a batch of several failed tasks that
 *    are all deterministic;
 *  - the engine — everything else: an unreachable host, a request or task wait that expired
 *    (`SearchIndexTaskStillRunning`), an `internal` / `system` / `auth` error, a 5xx, any
 *    `invalid_request` or HTTP 4xx whose code is not about a document (`invalid_index_uid`,
 *    `missing_payload`, `invalid_content_type`, `bad_request`, …), an HTTP refusal with no
 *    Meilisearch body other than 413 (a proxy's 402 or 409), a failed Postgres read.
 *
 * Unknown means engine, so an unforeseen failure can only hold the queue back, never discard
 * products as poison. Matched by `name`, never by class.
 */
function isDeterministic(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'SearchIndexBatchFailed' && error instanceof AggregateError) {
    return error.errors.length > 0 && error.errors.every((member: unknown) => isDeterministic(member));
  }
  if (error.name === 'SearchDocumentBuildFailed') return true;
  if (error.name === 'SearchIndexTaskFailed') {
    const said = (error as { meilisearchError?: { type?: unknown; code?: unknown } | null }).meilisearchError;
    if (typeof said?.type === 'string' && ENGINE_TYPES.has(said.type)) return false;
    return typeof said?.code === 'string' && DOCUMENT_LEVEL_CODES.has(said.code);
  }
  if (error.name === 'MeilisearchApiError') {
    const body = error.cause as { type?: unknown; code?: unknown } | undefined;
    if (typeof body?.type === 'string' && ENGINE_TYPES.has(body.type)) return false;
    // "Too large" says something about what was sent, whoever answered it.
    if ((error as { response?: { status?: unknown } }).response?.status === 413) return true;
    // Otherwise only a document-level code; a body with any other code, or none, is not about a document.
    return typeof body?.code === 'string' && DOCUMENT_LEVEL_CODES.has(body.code);
  }
  return false;
}

/** The bisection crossed the backstop: thrown out of it, and handled as an engine fault. */
class PoisonBackstopTripped extends Error {
  constructor(
    readonly refusedProductIds: readonly string[],
    readonly lastError: unknown,
  ) {
    super(`${refusedProductIds.length} products of one batch were refused on their own — more than half of it`);
    this.name = 'PoisonBackstopTripped';
  }
}

/**
 * One drain pass — exported so a test drives it directly, as the command outbox's
 * `runCommandOutboxDrainTick` is (R-22 item 6).
 *
 * An idle pass reads the backlog and stops, entering no system scope (issue #120's escape-hatch
 * audit row). Then: the back-off of an engine fault, the lease (`SET NX PX` 60 s with a random
 * token, a 15 s heartbeat extending it while the token holds it, released by token), the in-flight
 * ids of a pass that died moved back first, batches of 500 claimed, written and removed, failures
 * classified (R-22 item 7), and the post-sync announcement (item 8).
 */
export async function runSearchIndexSyncPass(deps: SearchIndexSyncPassDeps): Promise<SearchIndexSyncPassResult> {
  const now = deps.now ?? Date.now;
  const { store, log } = deps;
  const started = now();

  const backlog = await store.backlog();
  if (backlog.pending + backlog.inflight === 0 && !(deps.refreshSettings !== undefined && (await store.settingsDirty()))) {
    return { status: 'idle', ...QUIET };
  }
  const retry = await store.retryState();
  if (retry !== null && retry.notBefore > started) return { status: 'backoff', ...QUIET };

  const token = (deps.newToken ?? randomUUID)();
  if (!(await store.acquireLease(token, SEARCH_INDEX_SYNC_LEASE_TTL_MS))) {
    return { status: 'leased_elsewhere', ...QUIET };
  }
  let leaseLost = false;
  // When the lease was last known held: taken, or extended by a beat that answered "held". A beat
  // that never ran (skipped while `search` is absent, or a stalled event loop) confirms nothing,
  // so once the TTL less one beat has passed since this, the lease is no longer trusted.
  let leaseConfirmedAt = started;
  const stopHeartbeat = (deps.heartbeat ?? defaultHeartbeat)(() => {
    const sentAt = now();
    store.extendLease(token, SEARCH_INDEX_SYNC_LEASE_TTL_MS).then(
      (held) => {
        if (!held) leaseLost = true;
        else leaseConfirmedAt = Math.max(leaseConfirmedAt, sentAt);
      },
      (error: unknown) => {
        log.warn(
          { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, error: describeSearchError(error) },
          'search: could not extend the index sync lease; the pass goes on and the next beat retries',
        );
      },
    );
  }, SEARCH_INDEX_SYNC_HEARTBEAT_MS);

  const enter = deps.enterScope ?? (<T>(reason: string, run: () => Promise<T>): Promise<T> => enterSystemScope(reason, run));
  try {
    return await enter(SEARCH_INDEX_SYNC_SCOPE_REASON, () =>
      drain(deps, {
        started,
        retry,
        isLeaseLost: () => leaseLost || now() - leaseConfirmedAt >= SEARCH_INDEX_SYNC_LEASE_TRUST_MS,
      }),
    );
  } finally {
    stopHeartbeat();
    await store.releaseLease(token).catch((error: unknown) => {
      log.warn(
        { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, error: describeSearchError(error) },
        'search: could not release the index sync lease; it expires on its TTL',
      );
    });
  }
}

async function drain(
  deps: SearchIndexSyncPassDeps,
  pass: { started: number; retry: SearchIndexSyncRetryState | null; isLeaseLost: () => boolean },
): Promise<SearchIndexSyncPassResult> {
  const now = deps.now ?? Date.now;
  const { store, log } = deps;
  const batchSize = deps.batchSize ?? SEARCH_INDEX_SYNC_BATCH_SIZE;
  let retry = pass.retry;
  let drained = 0;
  let batches = 0;
  let poisoned = 0;
  let oldestSeen = Number.POSITIVE_INFINITY;
  let sinceAnnouncement = 0;
  let lastAnnouncementAt = pass.started;
  const announced = new Set<string>();

  const announce = (channelIds: readonly string[]): void => {
    if (channelIds.length === 0) return;
    deps.emit({
      eventId: randomUUID(),
      occurredAt: new Date(now()).toISOString(),
      channelIds: [...channelIds],
      productCount: sinceAnnouncement,
    });
    for (const id of channelIds) announced.add(id);
    sinceAnnouncement = 0;
    lastAnnouncementAt = now();
  };

  // Only a holder has in-flight ids, so any found now belong to a pass that died.
  const requeued = await store.requeueInflight();
  if (requeued > 0) {
    log.warn(
      { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, requeued },
      'search: re-queued product ids a previous index sync pass left in flight (deploy, crash or stalled job)',
    );
  }

  // A settings rewrite deferred while the lease was busy (re-review W5), first: taken before it
  // runs, so an attribute change during it marks it again; put back if it fails.
  if (deps.refreshSettings !== undefined && !pass.isLeaseLost() && (await store.takeSettingsDirty())) {
    try {
      await deps.refreshSettings({ isLeaseLost: pass.isLeaseLost });
      log.info({ module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE }, 'search: applied the deferred index settings rewrite');
    } catch (error) {
      // Still due whatever went wrong — a switched-off `catalog` included.
      await store.markSettingsDirty(now());
      rethrowIfModuleDisabled(error);
      log.error(
        { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, searchIndexSettingsDeferred: true, ...searchErrorFields(error) },
        'search: the deferred index settings rewrite failed; it stays due and the next pass retries it',
      );
    }
  }

  while (!pass.isLeaseLost()) {
    const claimed = await store.claim(batchSize);
    if (claimed.length === 0) break;
    batches += 1;
    for (const e of claimed) oldestSeen = Math.min(oldestSeen, e.score);

    // Ids written past `mark` (an older release, a hand edit) are settled here, never read.
    const valid = new Set(keepProductIds(claimed.map((e) => e.id), log, 'claim'));
    const invalid = claimed.filter((e) => !valid.has(e.id)).map((e) => e.id);
    if (invalid.length > 0) {
      await store.complete(invalid);
      drained += invalid.length;
    }
    const entries = claimed.filter((e) => valid.has(e.id));
    if (entries.length === 0) continue;

    const outcome = await drainBatch(deps, entries, retry, pass.isLeaseLost);
    if (!outcome.ok) break;
    if (retry !== null) {
      await store.clearRetryState();
      retry = null;
    }
    drained += entries.length;
    poisoned += outcome.poisoned;
    sinceAnnouncement += entries.length - outcome.poisoned;

    if (now() - lastAnnouncementAt >= SEARCH_INDEX_SYNC_ANNOUNCE_EVERY_MS) {
      // While draining: what the membership changes named so far, kept for the final announcement.
      announce(await store.changedChannels());
    }
  }

  // The channels are popped **before** the backlog is read: a mark writes its id before its
  // channel, so a channel popped while its product is still pending is always seen with a
  // non-empty backlog and put back, and one added after the pop waits for the next empty set.
  const channels = await store.popChangedChannels();
  const left = await store.backlog();
  const pending = left.pending + left.inflight;
  if (channels.length > 0) {
    if (pending === 0) announce(channels);
    else await store.addChangedChannels(channels);
  }

  const end = now();
  const oldestPendingAt = await store.oldestPendingAt();
  const oldest = Math.min(oldestSeen, oldestPendingAt ?? Number.POSITIVE_INFINITY);
  const result: SearchIndexSyncPassResult = {
    status: 'ran',
    drained,
    batches,
    poisoned,
    pending,
    oldestPendingAgeMs: Number.isFinite(oldest) ? Math.max(0, end - oldest) : 0,
    durationMs: end - pass.started,
    channelIds: [...announced],
  };
  const { status: _status, ...summary } = result;
  log.info({ module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, ...summary }, 'search: index sync pass finished');
  if (result.oldestPendingAgeMs > SEARCH_INDEX_SYNC_LAG_WARN_MS) {
    log.warn(
      { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, ...summary },
      'search: the index lags more than 4 minutes behind the catalogue',
    );
  }
  return result;
}

/**
 * One claimed batch: written (poison quarantined), or put back on an engine fault — or a tripped
 * bisection backstop — with the back-off raised. `ModuleDisabledError` is re-thrown with the ids
 * put back.
 */
async function drainBatch(
  deps: SearchIndexSyncPassDeps,
  entries: readonly PendingEntry[],
  retry: SearchIndexSyncRetryState | null,
  isLeaseLost: () => boolean,
): Promise<{ ok: true; poisoned: number } | { ok: false }> {
  const now = deps.now ?? Date.now;
  const { store, log } = deps;
  const productIds = entries.map((e) => e.id);
  let settled = false;
  /**
   * The lease is gone (review checkpoint 4): another pass may have re-queued these ids and claimed
   * them again, so a complete here would drop its claim and a put-back would hand it duplicates.
   * They are left in flight; the next holder of the lease re-queues them first.
   */
  const abandon = (error: unknown): { ok: false } => {
    settled = true;
    log.error(
      {
        module: 'search',
        queue: SEARCH_INDEX_SYNC_QUEUE,
        searchIndexSyncLeaseLost: true,
        ...(error === undefined ? {} : searchErrorFields(error)),
        productIds,
      },
      'search: the index sync pass lost its lease during this batch; the batch is left in flight for the next holder ' +
        'and the pass stops',
    );
    return { ok: false };
  };
  const guard: SearchIndexWriteGuard = { isLeaseLost };
  try {
    const poison = await syncBisecting(deps, productIds, { batchProductIds: productIds, refused: [], guard });
    if (isLeaseLost()) return abandon(undefined);
    const poisonIds = new Set(poison.map((p) => p.productId));
    const at = now();
    await store.quarantine(
      entries.filter((e) => poisonIds.has(e.id)),
      at,
    );
    for (const p of poison) {
      log.error(
        {
          module: 'search',
          queue: SEARCH_INDEX_SYNC_QUEUE,
          searchIndexPoisoned: true,
          ...searchErrorFields(p.error),
          productIds: [p.productId],
          batchProductIds: productIds,
        },
        'search: this product could not be indexed on its own; it is quarantined in the index-sync poison set ' +
          'until it changes again, an operator retries it, or the index is rebuilt',
      );
    }
    await store.complete(productIds.filter((id) => !poisonIds.has(id)));
    settled = true;
    return { ok: true, poisoned: poison.length };
  } catch (error) {
    rethrowIfModuleDisabled(error);
    if (isLeaseLost() || (error instanceof Error && error.name === 'SearchIndexLeaseLost')) return abandon(error);
    const attempt = (retry?.attempt ?? 0) + 1;
    const delayMs = Math.min(SEARCH_INDEX_SYNC_BACKOFF_FIRST_MS * 2 ** (attempt - 1), SEARCH_INDEX_SYNC_BACKOFF_MAX_MS);
    // The head: the oldest product claimed. The same head failing pass after pass is a wedge.
    const head = entries.reduce((oldest, e) => (e.score < oldest.score ? e : oldest), entries[0]!);
    const headFailures = retry?.head === head.id ? (retry.headFailures ?? 0) + 1 : 1;
    const at = now();
    if (error instanceof PoisonBackstopTripped && headFailures >= SEARCH_INDEX_SYNC_STUCK_AFTER) {
      // The backstop's own wedge (re-review W2): a batch of two or three with two bad documents
      // trips it on every pass. Once its head is stuck, the products refused on their own are
      // quarantined after all and the rest goes back without a back-off.
      const refused = new Set(error.refusedProductIds);
      await store.quarantine(entries.filter((e) => refused.has(e.id)), at);
      await store.putBack(entries.filter((e) => !refused.has(e.id)));
      settled = true;
      await store.clearRetryState();
      log.error(
        {
          module: 'search',
          queue: SEARCH_INDEX_SYNC_QUEUE,
          searchIndexSyncPoisonBackstop: true,
          searchIndexSyncStuck: true,
          searchIndexPoisoned: true,
          headProductId: head.id,
          headFailures,
          headAgeMs: Math.max(0, at - head.score),
          ...searchErrorFields(error.lastError),
          refusedProductIds: [...error.refusedProductIds],
          productIds,
          attempt,
        },
        'search: an index sync batch tripped the poison backstop pass after pass; the products refused on their own ' +
          'are quarantined in the index-sync poison set so the queue moves on',
      );
      return { ok: false };
    }
    await store.putBack(entries);
    settled = true;
    await store.setRetryState({ attempt, notBefore: at + delayMs, head: head.id, headFailures });
    const stuck =
      headFailures >= SEARCH_INDEX_SYNC_STUCK_AFTER
        ? { searchIndexSyncStuck: true, headProductId: head.id, headFailures, headAgeMs: Math.max(0, at - head.score) }
        : {};
    if (error instanceof PoisonBackstopTripped) {
      log.error(
        {
          module: 'search',
          queue: SEARCH_INDEX_SYNC_QUEUE,
          searchIndexSyncPoisonBackstop: true,
          ...stuck,
          ...searchErrorFields(error.lastError),
          refusedProductIds: [...error.refusedProductIds],
          productIds,
          attempt,
          retryInMs: delayMs,
        },
        'search: more than half of an index sync batch was refused product by product, which is not a few bad ' +
          'documents; nothing is quarantined, the batch stays pending and the drain backs off',
      );
    } else {
      log.error(
        {
          module: 'search',
          queue: SEARCH_INDEX_SYNC_QUEUE,
          ...stuck,
          ...searchErrorFields(error),
          productIds,
          attempt,
          retryInMs: delayMs,
        },
        'search: the index sync batch failed; its products stay pending and the drain backs off',
      );
    }
    return { ok: false };
  } finally {
    // `ModuleDisabledError`, or a store write that failed: the ids go back. Should this fail
    // too, they stay in flight and the next holder of the lease re-queues them.
    if (!settled) await store.putBack(entries);
  }
}

interface Bisection {
  readonly guard: SearchIndexWriteGuard;
  readonly batchProductIds: readonly string[];
  /** The products refused on their own so far, with what refused them. */
  readonly refused: Array<{ productId: string; error: unknown }>;
}

/**
 * Write `productIds`; on a deterministic failure ({@link isDeterministic}), halve and retry down to
 * single products. A single product still refused is poison, answered to the caller to quarantine.
 * Any other failure propagates and the whole claimed batch goes back. Should the refused products
 * reach the backstop ({@link SEARCH_INDEX_SYNC_BACKSTOP_MIN_POISONED} and more than half the
 * batch), bisecting stops at once and {@link PoisonBackstopTripped} propagates instead.
 */
async function syncBisecting(
  deps: SearchIndexSyncPassDeps,
  productIds: readonly string[],
  bisection: Bisection,
): Promise<Array<{ productId: string; error: unknown }>> {
  try {
    await deps.sync(productIds, bisection.guard);
    return [];
  } catch (error) {
    rethrowIfModuleDisabled(error);
    if (!isDeterministic(error) || bisection.guard.isLeaseLost()) throw error;
    if (productIds.length === 1) {
      bisection.refused.push({ productId: productIds[0]!, error });
      const count = bisection.refused.length;
      if (count >= SEARCH_INDEX_SYNC_BACKSTOP_MIN_POISONED && count * 2 > bisection.batchProductIds.length) {
        throw new PoisonBackstopTripped(
          bisection.refused.map((r) => r.productId),
          error,
        );
      }
      return [{ productId: productIds[0]!, error }];
    }
    deps.log.warn(
      {
        module: 'search',
        queue: SEARCH_INDEX_SYNC_QUEUE,
        ...searchErrorFields(error),
        productIds: [...productIds],
      },
      'search: a document of this batch could not be indexed; bisecting to find it',
    );
    const middle = Math.ceil(productIds.length / 2);
    return [
      ...(await syncBisecting(deps, productIds.slice(0, middle), bisection)),
      ...(await syncBisecting(deps, productIds.slice(middle), bisection)),
    ];
  }
}
