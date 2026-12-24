import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import type { SearchIndexProductsSyncedEvent } from '@endora-commerce/contracts';
import {
  SEARCH_INDEX_SYNC_QUEUE,
  SEARCH_INDEX_SYNC_SCOPE_REASON,
  SEARCH_INDEX_SYNC_WAKE_JOB_ID,
  createInlineSearchIndexSync,
  createQueuedSearchIndexSync,
  createRedisSearchIndexSyncStore,
  createThrottledWake,
  runSearchIndexSyncPass,
  type PendingEntry,
  type SearchIndexSyncPassDeps,
  type SearchIndexSyncRetryState,
  type SearchIndexSyncStore,
} from './search-index-sync.js';
import {
  SearchDocumentBuildFailed,
  SearchIndexLeaseLost,
  SearchIndexBatchFailed,
  SearchIndexTaskFailed,
  SearchIndexTaskStillRunning,
} from './search-indexer.js';

/**
 * The queued index updates (spec 202, research R-22 items 1 – 9) over an in-memory store and a
 * test clock. The Redis store's own semantics (`ZADD … LT`, `ZPOPMIN`, the lease scripts) are
 * proved against a real Redis in `backend/test/integration/search/index-sync-queue.test.ts`; this
 * store mirrors them so the pass can be driven without one.
 */

class Clock {
  constructor(public t = 1_000_000) {}
  now = (): number => this.t;
  advance(ms: number): void {
    this.t += ms;
  }
}

class MemoryStore implements SearchIndexSyncStore {
  pending = new Map<string, number>();
  inflight = new Map<string, number>();
  channels = new Set<string>();
  lease: { token: string; expiresAt: number } | null = null;
  retry: SearchIndexSyncRetryState | null = null;
  /** The quarantined poison products, with the time each was set aside. */
  poison = new Map<string, number>();
  /** Every store call, in order, for the ordering assertions. */
  log: string[] = [];

  constructor(private readonly clock: Clock) {}

  async mark(productIds: readonly string[], at: number, channelId?: string): Promise<void> {
    for (const id of productIds) {
      const current = this.pending.get(id);
      // `ZADD … LT`: a new member is added; an existing one keeps the lower (older) score.
      if (current === undefined || at < current) this.pending.set(id, at);
    }
    this.log.push(`mark:${productIds.join(',')}`);
    if (channelId !== undefined) {
      this.channels.add(channelId);
      this.log.push(`channel:${channelId}`);
    }
  }
  async backlog() {
    return { pending: this.pending.size, inflight: this.inflight.size };
  }
  async oldestPendingAt() {
    return this.pending.size === 0 ? null : Math.min(...this.pending.values());
  }
  private leaseHeld(): boolean {
    return this.lease !== null && this.lease.expiresAt > this.clock.now();
  }
  async acquireLease(token: string, ttlMs: number) {
    if (this.leaseHeld()) return false;
    this.lease = { token, expiresAt: this.clock.now() + ttlMs };
    return true;
  }
  async extendLease(token: string, ttlMs: number) {
    if (!this.leaseHeld() || this.lease!.token !== token) return false;
    this.lease!.expiresAt = this.clock.now() + ttlMs;
    return true;
  }
  async releaseLease(token: string) {
    if (this.lease?.token === token) this.lease = null;
  }
  async requeueInflight() {
    const n = this.inflight.size;
    for (const [id, score] of this.inflight) {
      const current = this.pending.get(id);
      if (current === undefined || score < current) this.pending.set(id, score);
    }
    this.inflight.clear();
    return n;
  }
  async claim(count: number): Promise<PendingEntry[]> {
    const entries = [...this.pending.entries()]
      .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, count)
      .map(([id, score]) => ({ id, score }));
    for (const e of entries) {
      this.pending.delete(e.id);
      this.inflight.set(e.id, e.score);
    }
    this.log.push(`claim:${entries.length}`);
    return entries;
  }
  async complete(ids: readonly string[]) {
    for (const id of ids) {
      this.inflight.delete(id);
      // Written at last: no longer poison.
      this.poison.delete(id);
    }
  }
  async quarantine(entries: readonly PendingEntry[], at: number) {
    for (const e of entries) {
      this.inflight.delete(e.id);
      this.poison.set(e.id, at);
    }
  }
  async putBack(entries: readonly PendingEntry[]) {
    for (const e of entries) {
      this.inflight.delete(e.id);
      const current = this.pending.get(e.id);
      if (current === undefined || e.score < current) this.pending.set(e.id, e.score);
    }
  }
  async retryState() {
    return this.retry;
  }
  async setRetryState(state: SearchIndexSyncRetryState) {
    this.retry = state;
  }
  async clearRetryState() {
    this.retry = null;
  }
  async changedChannels() {
    return [...this.channels];
  }
  async popChangedChannels() {
    const all = [...this.channels];
    this.channels.clear();
    this.log.push('pop-channels');
    return all;
  }
  settingsDirtyAt: number | null = null;
  async markSettingsDirty(at: number) {
    this.settingsDirtyAt = at;
  }
  async settingsDirty() {
    return this.settingsDirtyAt !== null;
  }
  async takeSettingsDirty() {
    const was = this.settingsDirtyAt !== null;
    this.settingsDirtyAt = null;
    return was;
  }
  async addChangedChannels(channelIds: readonly string[]) {
    for (const id of channelIds) this.channels.add(id);
  }
  readonly categoryScopes = new Map<string, boolean>();
  async categoryScope(channelId: string) {
    return this.categoryScopes.get(channelId);
  }
  async recordCategoryScope(channelId: string, restricted: boolean) {
    this.categoryScopes.set(channelId, restricted);
  }
}

interface LogLine {
  level: 'info' | 'warn' | 'error';
  obj: Record<string, unknown>;
  msg: string;
}

function harness(
  options: {
    sync?: (ids: readonly string[], guard?: { isLeaseLost(): boolean }) => Promise<unknown>;
    heartbeats?: Array<() => void>;
  } = {},
) {
  const clock = new Clock();
  const store = new MemoryStore(clock);
  const synced: string[][] = [];
  const events: SearchIndexProductsSyncedEvent[] = [];
  const lines: LogLine[] = [];
  const scopes: string[] = [];
  const heartbeats = options.heartbeats ?? [];
  const deps: SearchIndexSyncPassDeps = {
    store,
    sync: async (ids, guard) => {
      synced.push([...ids]);
      return options.sync?.(ids, guard);
    },
    emit: (event) => void events.push(event),
    log: {
      info: (obj, msg) => void lines.push({ level: 'info', obj: obj as Record<string, unknown>, msg }),
      warn: (obj, msg) => void lines.push({ level: 'warn', obj: obj as Record<string, unknown>, msg }),
      error: (obj, msg) => void lines.push({ level: 'error', obj: obj as Record<string, unknown>, msg }),
    },
    now: clock.now,
    enterScope: async (reason, run) => {
      scopes.push(reason);
      return run();
    },
    heartbeat: (beat) => {
      heartbeats.push(beat);
      return () => {
        const i = heartbeats.indexOf(beat);
        if (i >= 0) heartbeats.splice(i, 1);
      };
    },
  };
  return { clock, store, synced, events, lines, scopes, deps, heartbeats };
}

/** A product id: the shape of a PostgreSQL `uuid`, which is all a mark or a claim accepts. */
const uid = (group: number, n: number): string =>
  `${group.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => uid(0, i));
const P1 = uid(1, 1);
const P2 = uid(1, 2);
const P3 = uid(1, 3);
const A = uid(2, 1);
const B = uid(2, 2);
const X = uid(3, 1);
const DEAD_1 = uid(4, 1);
const DEAD_2 = uid(4, 2);
/** The poison product of the bisection cases: the sixth of `ids(8)`. */
const POISON = uid(0, 5);

const refused = (productId?: string, code = 'invalid_document_fields') =>
  new SearchIndexTaskFailed({
    taskUid: 41,
    what: 'document upsert into products_default',
    status: 'failed',
    meilisearchCode: code,
    detail: `refused ${productId ?? ''}`,
    meilisearchError: {
      message: `Document ${productId ?? ''} has an invalid field.`,
      code,
      type: 'invalid_request',
      link: `https://docs.meilisearch.com/errors#${code}`,
    },
    indexUid: 'products_default',
  });

/** An HTTP-level refusal, `MeilisearchApiError`'s shape: the response body as `cause`. */
const httpRefusal = (status: number, body: { code: string; type: string }) =>
  Object.assign(new Error(`${body.code} (${status})`), {
    name: 'MeilisearchApiError',
    cause: { message: `${body.code} (${status})`, ...body, link: `https://docs.meilisearch.com/errors#${body.code}` },
    response: { status, statusText: 'x', url: 'http://meili:7700/indexes/products_default/documents' },
  });

/** An HTTP refusal with no Meilisearch body — a proxy in front of the engine answered. */
const proxyRefusal = (status: number) =>
  Object.assign(new Error(`${status}: proxy`), {
    name: 'MeilisearchApiError',
    response: { status, statusText: 'x', url: 'http://meili:7700/indexes/products_default/documents' },
  });

const engineFault = (type: 'internal' | 'system' | 'auth') =>
  new SearchIndexTaskFailed({
    taskUid: 42,
    what: 'document upsert into products_default',
    status: 'failed',
    meilisearchCode: type === 'system' ? 'no_space_left_on_device' : `${type}_error`,
    meilisearchError: { message: `engine said ${type}`, code: `${type}_error`, type, link: 'https://docs.meilisearch.com/errors' },
    indexUid: 'products_default',
  });

const CH_1 = '3f9c2d4e-8b1a-4c2d-9e7f-1a2b3c4d5e61';
const CH_2 = '3f9c2d4e-8b1a-4c2d-9e7f-1a2b3c4d5e62';

describe('runSearchIndexSyncPass — dedupe and batches', () => {
  it('a product marked three times is synced once', async () => {
    const h = harness();
    const queued = createQueuedSearchIndexSync({ store: h.store, now: h.clock.now });
    await queued.mark([P1]);
    h.clock.advance(10);
    await queued.mark([P1]);
    await queued.mark([P1, P2]);
    const result = await runSearchIndexSyncPass(h.deps);
    expect(h.synced).toEqual([[P1, P2]]);
    expect(result).toMatchObject({ status: 'ran', drained: 2, batches: 1, poisoned: 0, pending: 0 });
  });

  it('a re-mark keeps the oldest time', async () => {
    const h = harness();
    const queued = createQueuedSearchIndexSync({ store: h.store, now: h.clock.now });
    await queued.mark([P1]);
    const first = h.clock.now();
    h.clock.advance(5_000);
    await queued.mark([P1]);
    expect(h.store.pending.get(P1)).toBe(first);
  });

  it('claims in batches of 500, moving each batch to the in-flight set before it is read', async () => {
    let inflightWhileSyncing = -1;
    let pendingWhileSyncing = -1;
    const h = harness({
      sync: async () => {
        if (inflightWhileSyncing === -1) {
          inflightWhileSyncing = h.store.inflight.size;
          pendingWhileSyncing = h.store.pending.size;
        }
      },
    });
    await h.store.mark(ids(1_201), h.clock.now());
    const result = await runSearchIndexSyncPass(h.deps);
    expect(h.synced.map((b) => b.length)).toEqual([500, 500, 201]);
    expect(inflightWhileSyncing).toBe(500);
    expect(pendingWhileSyncing).toBe(701);
    expect(h.store.inflight.size).toBe(0);
    expect(result).toMatchObject({ drained: 1_201, batches: 3, pending: 0 });
  });

  it('claim before read — a product re-marked while its batch is in flight is synced again by the next batch', async () => {
    const versions: string[] = [];
    let state = 'v1';
    const h = harness({
      sync: async (batch) => {
        versions.push(`${batch.join(',')}@${state}`);
        if (versions.length === 1) {
          // A write commits while the batch is being written: the product is re-marked.
          state = 'v2';
          await h.store.mark([P1], h.clock.now());
        }
      },
    });
    await h.store.mark([P1], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(versions).toEqual([`${P1}@v1`, `${P1}@v2`]);
    expect(h.store.pending.size + h.store.inflight.size).toBe(0);
  });
});

describe('runSearchIndexSyncPass — idle, back-off and the lease', () => {
  it('an idle pass reads the backlog and enters no system scope', async () => {
    const h = harness();
    const result = await runSearchIndexSyncPass(h.deps);
    expect(result.status).toBe('idle');
    expect(h.scopes).toEqual([]);
    expect(h.lines).toEqual([]);
  });

  it('a pass with work enters one system scope', async () => {
    const h = harness();
    await h.store.mark([P1], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(h.scopes).toEqual(['search: index sync pass']);
  });

  it('a second pass without the lease does nothing', async () => {
    const h = harness();
    await h.store.mark([P1], h.clock.now());
    await h.store.acquireLease('someone-else', 60_000);
    const result = await runSearchIndexSyncPass(h.deps);
    expect(result.status).toBe('leased_elsewhere');
    expect(h.synced).toEqual([]);
    expect(h.store.pending.size).toBe(1);
    expect(h.scopes).toEqual([]);
  });

  it('the heartbeat keeps the lease through a batch longer than its 60 s TTL; release is by token', async () => {
    const heartbeats: Array<() => void> = [];
    let secondPass: Awaited<ReturnType<typeof runSearchIndexSyncPass>> | undefined;
    const h = harness({
      heartbeats,
      sync: async () => {
        if (secondPass !== undefined) return;
        // 45 s in, one beat; 30 s later the TTL of the first acquisition is long past.
        h.clock.advance(45_000);
        for (const beat of [...heartbeats]) beat();
        await new Promise((resolve) => setImmediate(resolve));
        h.clock.advance(30_000);
        secondPass = await runSearchIndexSyncPass({ ...h.deps, enterScope: async (_r, run) => run() });
      },
    });
    await h.store.mark([P1, P2], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(secondPass?.status).toBe('leased_elsewhere');
    // Released on the way out: the lease is free again.
    expect(h.store.lease).toBeNull();
  });

  it('release does not drop a lease another holder took after ours expired', async () => {
    const h = harness({
      sync: async () => {
        h.clock.advance(61_000);
        h.store.lease = { token: 'other', expiresAt: h.clock.now() + 60_000 };
      },
    });
    await h.store.mark([P1], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(h.store.lease?.token).toBe('other');
  });

  it('a pass that lost its lease stops claiming after the batch in hand', async () => {
    const heartbeats: Array<() => void> = [];
    const h = harness({
      heartbeats,
      sync: async () => {
        h.store.lease = { token: 'thief', expiresAt: h.clock.now() + 60_000 };
        for (const beat of [...heartbeats]) beat();
        await new Promise((resolve) => setImmediate(resolve));
      },
    });
    await h.store.mark(ids(700), h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(h.synced).toHaveLength(1);
    expect(h.store.pending.size).toBe(200);
  });

  it.each([
    [44_999, false],
    [45_000, true],
  ])('with no confirming beat for %i ms the lease counts as lost: %s (a margin of one beat before the 60 s TTL)', async (silentMs, lost) => {
    const seen: boolean[] = [];
    const h = harness({
      sync: async (_ids, guard) => {
        h.clock.advance(silentMs);
        // An enqueue started now must land before the lease can expire under it.
        seen.push(guard!.isLeaseLost());
      },
    });
    await h.store.mark(ids(2), h.clock.now());
    await runSearchIndexSyncPass({ ...h.deps, batchSize: 1 });
    expect(seen[0]).toBe(lost);
    expect(h.synced).toHaveLength(lost ? 1 : 2);
  });

  it('the write is handed the lease check, so it stops before the next channel enqueue once the lease is lost', async () => {
    const heartbeats: Array<() => void> = [];
    const seen: boolean[] = [];
    const h = harness({
      heartbeats,
      sync: async (_ids, guard) => {
        seen.push(guard!.isLeaseLost());
        h.store.lease = { token: 'thief', expiresAt: h.clock.now() + 60_000 };
        for (const beat of [...heartbeats]) beat();
        await new Promise((resolve) => setImmediate(resolve));
        seen.push(guard!.isLeaseLost());
        // What `syncProducts` throws when its check answers "lost" before an enqueue.
        throw new SearchIndexLeaseLost();
      },
    });
    await h.store.mark([P1, P2], 500);
    const result = await runSearchIndexSyncPass(h.deps);
    expect(seen).toEqual([false, true]);
    // Neither completed nor put back: the holder that took the lease re-queues them; a put-back or
    // a complete here could undo what it has claimed since.
    expect(Object.fromEntries(h.store.inflight)).toEqual({ [P1]: 500, [P2]: 500 });
    expect(h.store.pending.size).toBe(0);
    expect(h.store.retry).toBeNull();
    expect(result).toMatchObject({ status: 'ran', drained: 0 });
    const line = h.lines.find((l) => l.level === 'error' && l.obj['searchIndexSyncLeaseLost'] === true);
    expect(line?.obj).toMatchObject({ module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, productIds: [P1, P2] });
  });

  it('a lease lost while the batch was written: it is not completed either', async () => {
    const heartbeats: Array<() => void> = [];
    const h = harness({
      heartbeats,
      sync: async () => {
        h.store.lease = { token: 'thief', expiresAt: h.clock.now() + 60_000 };
        for (const beat of [...heartbeats]) beat();
        await new Promise((resolve) => setImmediate(resolve));
      },
    });
    await h.store.mark([P1], 500);
    await runSearchIndexSyncPass(h.deps);
    expect(Object.fromEntries(h.store.inflight)).toEqual({ [P1]: 500 });
    expect(h.store.pending.size).toBe(0);
  });

  it('a pass whose beats were skipped (search absent) treats its lease as lost once a full TTL passed since the last confirmed extend', async () => {
    // The production heartbeat skips its beat while `search` is absent, so no extend can report a
    // loss; the pass must still stop once the lease may have expired under it.
    const h = harness({
      sync: async () => {
        h.clock.advance(60_000);
      },
    });
    await h.store.mark(ids(700), h.clock.now());
    const result = await runSearchIndexSyncPass(h.deps);
    expect(h.synced).toHaveLength(1);
    // The batch in hand is left in flight for the next holder (it may have been re-queued already).
    expect(h.store.inflight.size).toBe(500);
    expect(h.store.pending.size).toBe(200);
    expect(result.pending).toBe(700);
  });

  it('ids left in flight by a pass that died are re-queued first by the next holder, with their scores', async () => {
    const h = harness();
    h.store.inflight.set(DEAD_1, 100);
    h.store.inflight.set(DEAD_2, 200);
    const result = await runSearchIndexSyncPass(h.deps);
    expect(h.synced).toEqual([[DEAD_1, DEAD_2]]);
    expect(result.drained).toBe(2);
    expect(h.lines.some((l) => l.level === 'warn' && l.obj['requeued'] === 2)).toBe(true);
  });
});

describe('runSearchIndexSyncPass — failures', () => {
  it.each([
    ['an unreachable engine', () => Object.assign(new Error('request to http://meili:7700 failed'), { name: 'MeilisearchRequestError', cause: new Error('connect ECONNREFUSED') })],
    ['a task still running', () => new SearchIndexTaskStillRunning({ taskUid: 9, what: 'push', timeoutMs: 120_000 })],
    ['an internal task failure', () => engineFault('internal')],
    ['a system task failure (no space left)', () => engineFault('system')],
    ['an auth task failure', () => engineFault('auth')],
  ])('%s puts the batch back with its oldest score, backs off and bisects nothing', async (_label, fault) => {
    const h = harness({
      sync: async () => {
        throw fault();
      },
    });
    await h.store.mark([P1, P2, P3], 500);
    await h.store.mark([P1], 900);
    const result = await runSearchIndexSyncPass(h.deps);
    expect(h.synced).toEqual([[P1, P2, P3]]);
    expect(Object.fromEntries(h.store.pending)).toEqual({ [P1]: 500, [P2]: 500, [P3]: 500 });
    expect(h.store.inflight.size).toBe(0);
    expect(h.store.retry).toEqual({ attempt: 1, notBefore: h.clock.now() + 2_000, head: P1, headFailures: 1 });
    expect(result).toMatchObject({ status: 'ran', drained: 0, poisoned: 0, pending: 3 });
    const error = h.lines.find((l) => l.level === 'error');
    expect(error?.obj).toMatchObject({ module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, productIds: [P1, P2, P3], attempt: 1 });
    expect(error?.obj['error']).toMatchObject({ name: fault().name, message: fault().message });
  });

  it('the failure log carries the whole Meilisearch error, the index, the task and the cause', async () => {
    const h = harness({
      sync: async () => {
        throw engineFault('system');
      },
    });
    await h.store.mark([P1], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    const error = h.lines.find((l) => l.level === 'error')!;
    expect(error.obj).toMatchObject({
      indexUid: 'products_default',
      taskUid: 42,
      meilisearchError: { message: 'engine said system', code: 'system_error', type: 'system', link: 'https://docs.meilisearch.com/errors' },
    });
    expect((error.obj['error'] as { stack?: string }).stack).toContain('SearchIndexTaskFailed');
  });

  it('an HTTP-level refusal keeps its cause, the response body — once, and as what Meilisearch said', async () => {
    const apiError = Object.assign(new Error('Invalid API key'), {
      name: 'MeilisearchApiError',
      cause: { message: 'The provided API key is invalid.', code: 'invalid_api_key', type: 'auth', link: 'https://docs.meilisearch.com/errors#invalid_api_key' },
      response: { status: 403, statusText: 'Forbidden', url: 'http://meili:7700/indexes/products_default/documents' },
    });
    const h = harness({
      sync: async () => {
        throw apiError;
      },
    });
    await h.store.mark([P1], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    const error = h.lines.find((l) => l.level === 'error')!;
    expect(error.obj['meilisearchError']).toEqual(apiError.cause);
    expect(error.obj).not.toHaveProperty('cause');
    expect(error.obj['error']).toMatchObject({ cause: apiError.cause, response: { status: 403 } });
    expect(h.store.pending.has(P1)).toBe(true);
  });

  it('the back-off holds the following passes, doubles to 60 s, and is cleared by the next success', async () => {
    let fail = true;
    const h = harness({
      sync: async () => {
        if (fail) throw engineFault('internal');
      },
    });
    await h.store.mark([P1], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(h.store.retry?.attempt).toBe(1);

    h.clock.advance(1_000);
    expect((await runSearchIndexSyncPass(h.deps)).status).toBe('backoff');
    expect(h.synced).toHaveLength(1);

    const delays: number[] = [2_000];
    for (let attempt = 2; attempt <= 7; attempt += 1) {
      h.clock.advance(60_000);
      await runSearchIndexSyncPass(h.deps);
      delays.push(h.store.retry!.notBefore - h.clock.now());
    }
    expect(delays).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);

    fail = false;
    h.clock.advance(60_000);
    await runSearchIndexSyncPass(h.deps);
    expect(h.store.retry).toBeNull();
    expect(h.store.pending.size).toBe(0);
  });

  it('a refused document (invalid_request) is bisected to the one poison product, logged in full and not re-marked', async () => {
    const h = harness({
      sync: async (batch) => {
        if (batch.includes(POISON)) throw refused(batch.length === 1 ? POISON : undefined);
      },
    });
    await h.store.mark(ids(8), h.clock.now());
    const result = await runSearchIndexSyncPass(h.deps);

    expect(result).toMatchObject({ drained: 8, poisoned: 1, pending: 0 });
    expect(h.store.pending.size + h.store.inflight.size).toBe(0);
    // Every product but the poison one reached a successful sync.
    const succeeded = h.synced.filter((b) => !b.includes(POISON)).flat();
    expect(succeeded.sort()).toEqual(ids(8).filter((id) => id !== POISON));
    const poison = h.lines.find((l) => l.level === 'error' && (l.obj['productIds'] as string[] | undefined)?.length === 1);
    expect(poison?.obj).toMatchObject({
      searchIndexPoisoned: true,
      productIds: [POISON],
      batchProductIds: ids(8),
      indexUid: 'products_default',
      meilisearchError: { code: 'invalid_document_fields', type: 'invalid_request', link: 'https://docs.meilisearch.com/errors#invalid_document_fields' },
    });
    expect(h.store.retry).toBeNull();
    // Quarantined, not dropped: the poison set holds it with the time it was set aside.
    expect([...h.store.poison]).toEqual([[POISON, h.clock.now()]]);
  });

  it('a quarantined product written successfully later leaves the poison set', async () => {
    let broken = true;
    const h = harness({
      sync: async (batch) => {
        if (broken && batch.includes(POISON)) throw refused(POISON);
      },
    });
    await h.store.mark([POISON], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(h.store.poison.has(POISON)).toBe(true);
    broken = false;
    await h.store.mark([POISON], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(h.store.poison.size).toBe(0);
  });

  it.each([
    'missing_document_id',
    'invalid_document_id',
    'invalid_document_fields',
    'invalid_document_geo_field',
    'invalid_document_vectors_field',
    'document_fields_limit_reached',
    'payload_too_large',
    'malformed_payload',
  ])('a task refused with the document-level code %s is bisected', async (code) => {
    const h = harness({
      sync: async (batch) => {
        if (batch.includes(POISON)) throw refused(POISON, code);
      },
    });
    await h.store.mark(ids(8), h.clock.now());
    const result = await runSearchIndexSyncPass(h.deps);
    expect(result).toMatchObject({ poisoned: 1, pending: 0 });
    expect([...h.store.poison.keys()]).toEqual([POISON]);
  });

  it.each([
    ['an invalid_request about the settings', () => refused(undefined, 'invalid_settings_filterable_attributes')],
    ['an invalid_request about the index', () => refused(undefined, 'index_not_found')],
    ['an invalid_request with no code', () => Object.assign(refused(), { meilisearchError: { type: 'invalid_request' } })],
    ['HTTP 401', () => httpRefusal(401, { code: 'missing_authorization_header', type: 'auth' })],
    ['HTTP 403', () => httpRefusal(403, { code: 'invalid_api_key', type: 'auth' })],
    ['HTTP 404', () => httpRefusal(404, { code: 'index_not_found', type: 'invalid_request' })],
    ['HTTP 408', () => httpRefusal(408, { code: 'request_timeout', type: 'system' })],
    ['HTTP 429', () => httpRefusal(429, { code: 'too_many_requests', type: 'system' })],
    ['HTTP 500', () => httpRefusal(500, { code: 'internal', type: 'internal' })],
    ['HTTP 503', () => httpRefusal(503, { code: 'unavailable', type: 'system' })],
    ['HTTP 400 invalid_index_uid', () => httpRefusal(400, { code: 'invalid_index_uid', type: 'invalid_request' })],
    ['HTTP 400 missing_payload', () => httpRefusal(400, { code: 'missing_payload', type: 'invalid_request' })],
    ['HTTP 415 invalid_content_type', () => httpRefusal(415, { code: 'invalid_content_type', type: 'invalid_request' })],
    ['HTTP 400 bad_request', () => httpRefusal(400, { code: 'bad_request', type: 'invalid_request' })],
    ['HTTP 402 from a proxy, no body', () => proxyRefusal(402)],
    ['HTTP 409 from a proxy, no body', () => proxyRefusal(409)],
    ['HTTP 400 with no body', () => proxyRefusal(400)],
    ['a Postgres read that failed', () => Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })],
  ])('%s is an engine fault: the batch goes back and nothing is bisected or quarantined', async (_label, fault) => {
    const h = harness({
      sync: async () => {
        throw fault();
      },
    });
    await h.store.mark(ids(4), 500);
    await runSearchIndexSyncPass(h.deps);
    expect(h.synced).toEqual([ids(4)]);
    expect(h.store.pending.size).toBe(4);
    expect(h.store.poison.size).toBe(0);
    expect(h.store.retry?.attempt).toBe(1);
  });

  it.each([
    ['HTTP 413 payload_too_large', () => httpRefusal(413, { code: 'payload_too_large', type: 'invalid_request' })],
    ['HTTP 400 malformed_payload', () => httpRefusal(400, { code: 'malformed_payload', type: 'invalid_request' })],
    ['HTTP 413 with no body (a proxy limit)', () => proxyRefusal(413)],
    ['a thrown document build error', () => new SearchDocumentBuildFailed({ productId: POISON, channelId: CH_1, cause: new TypeError("Cannot read properties of undefined (reading 'pl-PL')") })],
  ])('%s is deterministic: bisected down to the one product, which is quarantined', async (_label, fault) => {
    const h = harness({
      sync: async (batch) => {
        if (batch.includes(POISON)) throw fault();
      },
    });
    await h.store.mark(ids(8), h.clock.now());
    const result = await runSearchIndexSyncPass(h.deps);
    expect(result).toMatchObject({ poisoned: 1, drained: 8, pending: 0 });
    expect([...h.store.poison.keys()]).toEqual([POISON]);
    expect(h.store.retry).toBeNull();
    const line = h.lines.find((l) => l.level === 'error' && l.obj['searchIndexPoisoned'] === true);
    expect(line?.obj).toMatchObject({ productIds: [POISON], batchProductIds: ids(8), error: { name: fault().name } });
  });

  describe('the bisection backstop: at least two poisoned and more than half the batch ⇒ nothing is quarantined', () => {
    it('five of eight refused: the whole batch goes back with its scores, the drain backs off, one error line says why', async () => {
      const bad = new Set(ids(8).slice(0, 5));
      const h = harness({
        sync: async (batch) => {
          if (batch.some((id) => bad.has(id))) throw refused();
        },
      });
      await h.store.mark(ids(8), 700);
      const result = await runSearchIndexSyncPass(h.deps);
      expect(result).toMatchObject({ poisoned: 0, drained: 0, pending: 8 });
      expect(Object.values(Object.fromEntries(h.store.pending))).toEqual(Array(8).fill(700));
      expect(h.store.poison.size).toBe(0);
      expect(h.store.inflight.size).toBe(0);
      expect(h.store.retry?.attempt).toBe(1);
      const line = h.lines.find((l) => l.level === 'error' && l.obj['searchIndexSyncPoisonBackstop'] === true);
      expect(line?.obj).toMatchObject({ module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, productIds: ids(8), attempt: 1 });
      expect((line?.obj['refusedProductIds'] as string[]).length).toBeGreaterThanOrEqual(2);
      expect(line?.obj['error']).toMatchObject({ name: 'SearchIndexTaskFailed' });
    });

    it('stops bisecting as soon as the threshold is crossed', async () => {
      const h = harness({
        sync: async () => {
          throw refused();
        },
      });
      await h.store.mark(ids(8), 700);
      await runSearchIndexSyncPass(h.deps);
      // 8 → 4 → 2 → 1, 1 (two singles), 2 → 1, 1 (four singles > half of eight): no further calls.
      expect(h.synced.filter((b) => b.length === 1).length).toBeLessThanOrEqual(5);
      expect(h.store.pending.size).toBe(8);
    });

    it('both of a two-product batch refused: backed off, not quarantined', async () => {
      const h = harness({
        sync: async () => {
          throw refused();
        },
      });
      await h.store.mark([P1, P2], 700);
      await runSearchIndexSyncPass(h.deps);
      expect(h.store.poison.size).toBe(0);
      expect(h.store.pending.size).toBe(2);
    });

    it('a small batch that trips it pass after pass is quarantined once its head is stuck — no wedge', async () => {
      const h = harness({
        sync: async () => {
          throw refused();
        },
      });
      await h.store.mark([P1, P2], 700);
      const pending: number[] = [];
      for (let pass = 1; pass <= 5; pass += 1) {
        h.lines.length = 0;
        await runSearchIndexSyncPass(h.deps);
        pending.push(h.store.pending.size);
        h.clock.advance(60_000);
      }
      expect(pending).toEqual([2, 2, 2, 2, 0]);
      expect([...h.store.poison.keys()].sort()).toEqual([P1, P2].sort());
      expect(h.store.inflight.size).toBe(0);
      // The drain is not held back any more.
      expect(h.store.retry).toBeNull();
      const line = h.lines.find((l) => l.level === 'error' && l.obj['searchIndexSyncPoisonBackstop'] === true);
      expect(line?.obj).toMatchObject({
        searchIndexSyncStuck: true,
        searchIndexPoisoned: true,
        headFailures: 5,
        refusedProductIds: [P1, P2],
      });
    });

    it('two of eight refused: both are quarantined (under half)', async () => {
      const bad = new Set([ids(8)[1]!, ids(8)[6]!]);
      const h = harness({
        sync: async (batch) => {
          if (batch.some((id) => bad.has(id))) throw refused();
        },
      });
      await h.store.mark(ids(8), 700);
      const result = await runSearchIndexSyncPass(h.deps);
      expect(result).toMatchObject({ poisoned: 2, pending: 0 });
      expect([...h.store.poison.keys()].sort()).toEqual([...bad].sort());
    });

    it('a one-product batch refused: quarantined (a single bad edit must not wedge the queue)', async () => {
      const h = harness({
        sync: async () => {
          throw refused(P1);
        },
      });
      await h.store.mark([P1], 700);
      await runSearchIndexSyncPass(h.deps);
      expect([...h.store.poison.keys()]).toEqual([P1]);
      expect(h.store.pending.size).toBe(0);
    });
  });

  it('the same head failing a fifth time is logged with searchIndexSyncStuck, the attempt and the head age', async () => {
    const h = harness({
      sync: async () => {
        throw engineFault('internal');
      },
    });
    const markedAt = h.clock.now();
    await h.store.mark([P1, P2], markedAt);
    const stuck: Array<Record<string, unknown>> = [];
    for (let i = 1; i <= 6; i += 1) {
      h.lines.length = 0;
      await runSearchIndexSyncPass(h.deps);
      const line = h.lines.find((l) => l.level === 'error')!;
      stuck.push(line.obj);
      h.clock.advance(60_000);
    }
    expect(stuck.map((o) => o['searchIndexSyncStuck'] ?? false)).toEqual([false, false, false, false, true, true]);
    expect(stuck[4]).toMatchObject({ attempt: 5, headProductId: P1, headFailures: 5, headAgeMs: 4 * 60_000 });
    expect(h.store.retry).toMatchObject({ head: P1, headFailures: 6 });
  });

  it('a batch whose several tasks were all refused documents bisects; one engine fault among them does not', async () => {
    const h = harness({
      sync: async (batch) => {
        if (batch.length > 1) throw new SearchIndexBatchFailed([refused(), engineFault('internal')], 'a sync');
      },
    });
    await h.store.mark([A, B], h.clock.now());
    await runSearchIndexSyncPass(h.deps);
    expect(h.synced).toEqual([[A, B]]);
    expect(h.store.pending.size).toBe(2);
    expect(h.store.retry?.attempt).toBe(1);
  });

  it('ModuleDisabledError is re-thrown and the ids go back', async () => {
    const h = harness({
      sync: async () => {
        throw new ModuleDisabledError('catalog');
      },
    });
    await h.store.mark([P1, P2], 700);
    await expect(runSearchIndexSyncPass(h.deps)).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(Object.fromEntries(h.store.pending)).toEqual({ [P1]: 700, [P2]: 700 });
    expect(h.store.inflight.size).toBe(0);
    expect(h.store.lease).toBeNull();
  });
});

describe('runSearchIndexSyncPass — search.index.products_synced', () => {
  it('announces only the channels a membership change named, once the set is empty', async () => {
    const h = harness();
    const queued = createQueuedSearchIndexSync({ store: h.store, now: h.clock.now });
    await queued.mark([P1], { channelId: CH_1 });
    await queued.mark([P2]);
    await runSearchIndexSyncPass(h.deps);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ channelIds: [CH_1], productCount: 2 });
    expect(typeof h.events[0]!.eventId).toBe('string');
    expect(new Date(h.events[0]!.occurredAt).getTime()).toBe(h.clock.now());
    expect(h.store.channels.size).toBe(0);
  });

  it('records the channel after the product id', async () => {
    const h = harness();
    const queued = createQueuedSearchIndexSync({ store: h.store, now: h.clock.now });
    await queued.mark([P1], { channelId: CH_1 });
    expect(h.store.log).toEqual([`mark:${P1}`, `channel:${CH_1}`]);
  });

  it('a stretch of product edits only announces nothing', async () => {
    const h = harness();
    const queued = createQueuedSearchIndexSync({ store: h.store, now: h.clock.now });
    await queued.mark([P1]);
    await queued.mark([P2, P3]);
    await runSearchIndexSyncPass(h.deps);
    expect(h.events).toEqual([]);
  });

  it('pops the channels before reading the pending count: a channel whose product is still pending is kept', async () => {
    // The pass ends on an engine fault: products remain, so the channel must not be announced.
    const h = harness({
      sync: async () => {
        throw engineFault('internal');
      },
    });
    await h.store.mark([P1], h.clock.now(), CH_1);
    await runSearchIndexSyncPass(h.deps);
    expect(h.events).toEqual([]);
    expect([...h.store.channels]).toEqual([CH_1]);
    const popAt = h.store.log.indexOf('pop-channels');
    expect(popAt).toBeGreaterThan(-1);
  });

  it('announces the current channels at most once per 30 s while draining, without clearing them', async () => {
    const h = harness({
      sync: async () => {
        h.clock.advance(12_000);
        // The heartbeat beats on through the drain, as every 15 s in production.
        for (const beat of [...h.heartbeats]) beat();
        await new Promise((resolve) => setImmediate(resolve));
      },
    });
    await h.store.mark(ids(2_000), h.clock.now(), CH_1);
    await h.store.mark([X], h.clock.now(), CH_2);
    await runSearchIndexSyncPass(h.deps);
    // Five batches of 12 s: one announcement during the drain (at 36 s), one on empty.
    expect(h.events.map((e) => [...e.channelIds].sort())).toEqual([
      [CH_1, CH_2].sort(),
      [CH_1, CH_2].sort(),
    ]);
    expect(h.events[0]!.productCount).toBe(1_500);
    expect(h.events[1]!.productCount).toBe(501);
  });
});

describe('runSearchIndexSyncPass — the pass summary', () => {
  it('logs drained, batches, poisoned, pending, oldestPendingAgeMs, durationMs and the channels', async () => {
    const h = harness({
      sync: async () => {
        h.clock.advance(250);
      },
    });
    await h.store.mark([P1, P2], h.clock.now() - 3_000, CH_1);
    await runSearchIndexSyncPass(h.deps);
    const summary = h.lines.find((l) => l.level === 'info' && 'drained' in l.obj)!;
    expect(summary.obj).toMatchObject({
      module: 'search',
      queue: SEARCH_INDEX_SYNC_QUEUE,
      drained: 2,
      batches: 1,
      poisoned: 0,
      pending: 0,
      oldestPendingAgeMs: 3_250,
      durationMs: 250,
      channelIds: [CH_1],
    });
  });

  it('warns when the oldest pending product is older than 4 minutes', async () => {
    const h = harness();
    await h.store.mark([P1], h.clock.now() - 241_000);
    await runSearchIndexSyncPass(h.deps);
    expect(h.lines.some((l) => l.level === 'warn' && (l.obj['oldestPendingAgeMs'] as number) >= 241_000)).toBe(true);
  });

  it('does not warn for a lag under 4 minutes', async () => {
    const h = harness();
    await h.store.mark([P1], h.clock.now() - 1_000);
    await runSearchIndexSyncPass(h.deps);
    expect(h.lines.filter((l) => l.level === 'warn')).toEqual([]);
  });
});

describe('product ids are UUIDs — anything else is dropped, logged at error (review checkpoint 4)', () => {
  const errorLog = () => {
    const lines: Array<{ obj: Record<string, unknown>; msg: string }> = [];
    return { lines, log: { error: (obj: object, msg: string) => void lines.push({ obj: obj as Record<string, unknown>, msg }) } };
  };

  it('a queued mark drops an id that is not a UUID and marks the rest', async () => {
    const clock = new Clock();
    const store = new MemoryStore(clock);
    const { lines, log } = errorLog();
    const queued = createQueuedSearchIndexSync({ store, now: clock.now, log });
    await queued.mark([P1, 'not-a-uuid', "1' OR '1'='1"], { channelId: CH_1 });
    expect([...store.pending.keys()]).toEqual([P1]);
    expect([...store.channels]).toEqual([CH_1]);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.obj).toMatchObject({
      module: 'search',
      queue: SEARCH_INDEX_SYNC_QUEUE,
      searchIndexInvalidProductIds: true,
      invalidIds: ['not-a-uuid', "1' OR '1'='1"],
    });
  });

  it('a queued mark of nothing but invalid ids writes nothing and wakes nothing', async () => {
    const clock = new Clock();
    const store = new MemoryStore(clock);
    const wake = vi.fn();
    const { lines, log } = errorLog();
    await createQueuedSearchIndexSync({ store, now: clock.now, wake, log }).mark(['nope']);
    expect(store.log).toEqual([]);
    expect(wake).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
  });

  it('an inline mark drops it the same way and syncs the rest', async () => {
    const calls: string[][] = [];
    const { lines, log } = errorLog();
    const inline = createInlineSearchIndexSync({ sync: async (batch) => void calls.push([...batch]), log });
    await inline.mark(['bad', P2]);
    expect(calls).toEqual([[P2]]);
    expect(lines[0]!.obj).toMatchObject({ searchIndexInvalidProductIds: true, invalidIds: ['bad'] });
  });

  it('a pass completes a claimed id that is not a UUID without syncing it, logged at error', async () => {
    const h = harness();
    // Written past `mark` — by an older release, or by hand.
    h.store.pending.set('legacy-id', 100);
    h.store.pending.set(P1, 200);
    const result = await runSearchIndexSyncPass(h.deps);
    expect(h.synced).toEqual([[P1]]);
    expect(h.store.pending.size + h.store.inflight.size).toBe(0);
    expect(result).toMatchObject({ status: 'ran', drained: 2, pending: 0 });
    const error = h.lines.find((l) => l.level === 'error');
    expect(error?.obj).toMatchObject({ module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, searchIndexInvalidProductIds: true, invalidIds: ['legacy-id'] });
  });
});

describe('exclusive — a full reindex writes the index under the drain lease (review checkpoint 4, W3)', () => {
  function queuedWithLease() {
    const h = harness();
    const wake = vi.fn();
    const slept: number[] = [];
    const queued = createQueuedSearchIndexSync({
      store: h.store,
      now: h.clock.now,
      wake,
      heartbeat: () => () => undefined,
      sleep: async (ms) => {
        slept.push(ms);
        h.clock.advance(ms);
        // Someone released it meanwhile?
      },
    });
    return { h, queued, wake, slept };
  }

  it('takes the lease, re-queues what a dead pass left in flight, runs the work, releases and wakes the drain', async () => {
    const { h, queued, wake } = queuedWithLease();
    h.store.inflight.set(DEAD_1, 100);
    const order: string[] = [];
    const value = await queued.exclusive('test reindex', async () => {
      order.push(`lease:${h.store.lease !== null}`, `inflight:${h.store.inflight.size}`, `pending:${h.store.pending.size}`);
      return 42;
    });
    expect(value).toBe(42);
    expect(order).toEqual(['lease:true', 'inflight:0', 'pending:1']);
    expect(h.store.lease).toBeNull();
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('its heartbeat keeps the lease through a reindex longer than the 60 s TTL', async () => {
    const h = harness();
    const beats: Array<() => void> = [];
    const queued = createQueuedSearchIndexSync({
      store: h.store,
      now: h.clock.now,
      heartbeat: (beat) => {
        beats.push(beat);
        return () => undefined;
      },
    });
    await h.store.mark([P1], h.clock.now());
    let during: Awaited<ReturnType<typeof runSearchIndexSyncPass>> | undefined;
    await queued.exclusive('test reindex', async () => {
      // 45 s in, one beat; 30 s later the TTL of the first acquisition is long past.
      h.clock.advance(45_000);
      for (const beat of beats) beat();
      await new Promise((resolve) => setImmediate(resolve));
      h.clock.advance(30_000);
      during = await runSearchIndexSyncPass(h.deps);
    });
    expect(beats).toHaveLength(1);
    expect(during?.status).toBe('leased_elsewhere');
    expect(h.synced).toEqual([]);
  });

  it('hands the work its lease: no confirming beat for 45 s and the guard answers lost; the reindex fails', async () => {
    const h = harness();
    const queued = createQueuedSearchIndexSync({ store: h.store, now: h.clock.now, heartbeat: () => () => undefined });
    const seen: boolean[] = [];
    await expect(
      queued.exclusive('test reindex', async (guard) => {
        seen.push(guard.isLeaseLost());
        h.clock.advance(45_000);
        seen.push(guard.isLeaseLost());
        return 'done';
      }),
    ).rejects.toMatchObject({ name: 'SearchIndexLeaseLost' });
    expect(seen).toEqual([false, true]);
    expect(h.store.lease).toBeNull();
  });

  it('a beat that finds the lease gone fails the reindex too, even when the work returned', async () => {
    const h = harness();
    const beats: Array<() => void> = [];
    const queued = createQueuedSearchIndexSync({
      store: h.store,
      now: h.clock.now,
      heartbeat: (beat) => {
        beats.push(beat);
        return () => undefined;
      },
    });
    await expect(
      queued.exclusive('test reindex', async () => {
        h.store.lease = { token: 'thief', expiresAt: h.clock.now() + 60_000 };
        for (const beat of beats) beat();
        await new Promise((resolve) => setImmediate(resolve));
        return 'done';
      }),
    ).rejects.toMatchObject({ name: 'SearchIndexLeaseLost' });
    // Its release left the other holder's lease alone.
    expect(h.store.lease?.token).toBe('thief');
  });

  it('without a beat the lease lapses after its TTL (the case above is not vacuous)', async () => {
    const h = harness();
    const queued = createQueuedSearchIndexSync({ store: h.store, now: h.clock.now, heartbeat: () => () => undefined });
    await h.store.mark([P1], h.clock.now());
    let during: Awaited<ReturnType<typeof runSearchIndexSyncPass>> | undefined;
    await expect(
      queued.exclusive('test reindex', async () => {
        h.clock.advance(75_000);
        during = await runSearchIndexSyncPass(h.deps);
      }),
    ).rejects.toMatchObject({ name: 'SearchIndexLeaseLost' });
    expect(during?.status).toBe('ran');
  });

  it('while it runs a drain pass is leased_elsewhere; what was marked meanwhile drains after it', async () => {
    const { h, queued } = queuedWithLease();
    let during: Awaited<ReturnType<typeof runSearchIndexSyncPass>> | undefined;
    await queued.exclusive('test reindex', async () => {
      // An eviction commits during the reindex and marks its product.
      await h.store.mark([P1], h.clock.now());
      during = await runSearchIndexSyncPass(h.deps);
    });
    expect(during?.status).toBe('leased_elsewhere');
    expect(h.synced).toEqual([]);
    const after = await runSearchIndexSyncPass(h.deps);
    expect(after).toMatchObject({ status: 'ran', drained: 1 });
    expect(h.synced).toEqual([[P1]]);
  });

  it('the lease held and no wait: SearchIndexBusy, and the work never runs', async () => {
    const { h, queued } = queuedWithLease();
    await h.store.acquireLease('drain', 60_000);
    const work = vi.fn(async () => 1);
    await expect(queued.exclusive('test reindex', work)).rejects.toMatchObject({ name: 'SearchIndexBusy' });
    expect(work).not.toHaveBeenCalled();
    expect(h.store.lease?.token).toBe('drain');
  });

  it('waits for the lease up to waitMs, then runs', async () => {
    const { h, queued, slept } = queuedWithLease();
    await h.store.acquireLease('drain', 3_500);
    const work = vi.fn(async () => 'done');
    expect(await queued.exclusive('test reindex', work, { waitMs: 10_000 })).toBe('done');
    expect(slept.length).toBeGreaterThan(0);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('waits no longer than waitMs', async () => {
    const { h, queued } = queuedWithLease();
    await h.store.acquireLease('drain', 600_000);
    await expect(queued.exclusive('test reindex', async () => 1, { waitMs: 5_000 })).rejects.toMatchObject({ name: 'SearchIndexBusy' });
  });

  it('a failed reindex releases the lease and its error reaches the caller', async () => {
    const { h, queued } = queuedWithLease();
    await expect(
      queued.exclusive('test reindex', async () => {
        throw engineFault('system');
      }),
    ).rejects.toBeInstanceOf(SearchIndexTaskFailed);
    expect(h.store.lease).toBeNull();
  });

  it('inline (no queue connection): there is no drain to exclude, the work runs at once', async () => {
    const inline = createInlineSearchIndexSync({ sync: async () => undefined });
    expect(await inline.exclusive('test reindex', async () => 7)).toBe(7);
  });
});

describe('index settings deferred while the lease was busy (re-review W5)', () => {
  it('a queued sync records the settings as dirty and wakes the drain', async () => {
    const clock = new Clock();
    const store = new MemoryStore(clock);
    const wake = vi.fn();
    await createQueuedSearchIndexSync({ store, now: clock.now, wake }).markSettingsDirty();
    expect(store.settingsDirtyAt).toBe(clock.now());
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('the next pass applies them under its lease, even with nothing pending, and clears the flag first', async () => {
    const h = harness();
    const applied: Array<{ lease: string | undefined; dirtyDuring: boolean; lost: boolean }> = [];
    await h.store.markSettingsDirty(h.clock.now());
    const result = await runSearchIndexSyncPass({
      ...h.deps,
      refreshSettings: async (guard) => {
        applied.push({ lease: h.store.lease?.token, dirtyDuring: await h.store.settingsDirty(), lost: guard.isLeaseLost() });
      },
    });
    expect(result.status).toBe('ran');
    expect(applied).toHaveLength(1);
    expect(applied[0]!.lease).toBeDefined();
    // Cleared before applying: a change during the rewrite marks it again for the next pass.
    expect(applied[0]!.dirtyDuring).toBe(false);
    expect(applied[0]!.lost).toBe(false);
    expect(h.scopes).toEqual([SEARCH_INDEX_SYNC_SCOPE_REASON]);
    expect(h.store.settingsDirtyAt).toBeNull();
  });

  it('a failed rewrite leaves them dirty for the next pass and is logged at error', async () => {
    const h = harness();
    await h.store.markSettingsDirty(h.clock.now());
    await runSearchIndexSyncPass({
      ...h.deps,
      refreshSettings: async () => {
        throw engineFault('internal');
      },
    });
    expect(h.store.settingsDirtyAt).not.toBeNull();
    const line = h.lines.find((l) => l.level === 'error' && l.obj['searchIndexSettingsDeferred'] === true);
    expect(line?.obj).toMatchObject({ module: 'search', error: { name: 'SearchIndexTaskFailed' } });
  });

  it('a clean pass with nothing dirty and nothing pending stays idle', async () => {
    const h = harness();
    const refreshSettings = vi.fn();
    expect((await runSearchIndexSyncPass({ ...h.deps, refreshSettings })).status).toBe('idle');
    expect(refreshSettings).not.toHaveBeenCalled();
  });
});

describe('createInlineSearchIndexSync — no queue connection', () => {
  it('syncs the marked products at once, in batches of 500, and announces nothing', async () => {
    const calls: string[][] = [];
    const inline = createInlineSearchIndexSync({ sync: async (batch) => void calls.push([...batch]) });
    expect(inline.mode).toBe('inline');
    await inline.mark([P1], { channelId: CH_1 });
    await inline.mark(ids(1_100));
    expect(calls.map((b) => b.length)).toEqual([1, 500, 500, 100]);
    expect(calls[0]).toEqual([P1]);
  });

  it('lets a sync failure reach the caller, which logs it', async () => {
    const inline = createInlineSearchIndexSync({
      sync: async () => {
        throw engineFault('internal');
      },
    });
    await expect(inline.mark([P1])).rejects.toBeInstanceOf(SearchIndexTaskFailed);
  });
});

describe('createQueuedSearchIndexSync and the wake', () => {
  it('marks and then wakes the drain', async () => {
    const clock = new Clock();
    const store = new MemoryStore(clock);
    const wake = vi.fn();
    const queued = createQueuedSearchIndexSync({ store, now: clock.now, wake });
    expect(queued.mode).toBe('queued');
    await queued.mark([P1]);
    expect(store.pending.has(P1)).toBe(true);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('marks nothing for an empty list', async () => {
    const clock = new Clock();
    const store = new MemoryStore(clock);
    const wake = vi.fn();
    await createQueuedSearchIndexSync({ store, now: clock.now, wake }).mark([]);
    expect(store.log).toEqual([]);
    expect(wake).not.toHaveBeenCalled();
  });

  it('a wake is one deduplicated delayed job, added at most once per second per process', async () => {
    const clock = new Clock();
    const added: Array<{ name: string; options: unknown }> = [];
    const wake = createThrottledWake({
      add: async (name, _data, options) => void added.push({ name, options }),
      now: clock.now,
      log: { warn: vi.fn() },
    });
    wake();
    wake();
    clock.advance(999);
    wake();
    clock.advance(1);
    wake();
    await new Promise((resolve) => setImmediate(resolve));
    expect(added).toHaveLength(2);
    expect(added[0]!.options).toEqual({
      jobId: SEARCH_INDEX_SYNC_WAKE_JOB_ID,
      delay: 1_000,
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it('a failed wake never rejects and is logged with its full error; the tick is the backstop', async () => {
    const warn = vi.fn();
    const wake = createThrottledWake({
      add: async () => {
        throw Object.assign(new Error('Connection is closed.'), { code: 'ECONNRESET' });
      },
      now: () => 0,
      log: { warn },
    });
    expect(() => wake()).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatchObject({ error: { message: 'Connection is closed.', code: 'ECONNRESET' } });
  });
});

/**
 * Issue #2680 (#2878 review) — whether a channel had category assignments when its documents were
 * last projected. It is kept beside the marks, so the subscriber can tell a channel's first category
 * assignment or its last from any other without reading a count after the commit.
 */
describe('the category scope a channel was last projected under', () => {
  it('queued: kept in the store, unknown until recorded', async () => {
    const store = new MemoryStore(new Clock());
    const queued = createQueuedSearchIndexSync({ store, now: () => 0 });
    expect(await queued.categoryScope(CH_1)).toBeUndefined();
    await queued.recordCategoryScope(CH_1, true);
    expect(await queued.categoryScope(CH_1)).toBe(true);
    expect(store.categoryScopes.get(CH_1)).toBe(true);
    await queued.recordCategoryScope(CH_1, false);
    expect(await queued.categoryScope(CH_1)).toBe(false);
  });

  it('Redis: one hash field per channel under the store prefix, 1 or 0', async () => {
    const hash = new Map<string, Map<string, string>>();
    const redis = {
      hget: async (key: string, field: string) => hash.get(key)?.get(field) ?? null,
      hset: async (key: string, field: string, value: string) => {
        if (!hash.has(key)) hash.set(key, new Map());
        hash.get(key)!.set(field, value);
        return 1;
      },
    };
    const store = createRedisSearchIndexSyncStore(redis as unknown as Parameters<typeof createRedisSearchIndexSyncStore>[0], {
      keyPrefix: 'test:',
    });
    expect(await store.categoryScope(CH_1)).toBeUndefined();
    await store.recordCategoryScope(CH_1, true);
    expect(hash.get('test:category_scope')?.get(CH_1)).toBe('1');
    expect(await store.categoryScope(CH_1)).toBe(true);
    await store.recordCategoryScope(CH_1, false);
    expect(await store.categoryScope(CH_1)).toBe(false);
  });

  it('inline: kept by the process, unknown until recorded', async () => {
    const inline = createInlineSearchIndexSync({ sync: async () => undefined });
    expect(await inline.categoryScope(CH_1)).toBeUndefined();
    await inline.recordCategoryScope(CH_1, true);
    expect(await inline.categoryScope(CH_1)).toBe(true);
  });
});
