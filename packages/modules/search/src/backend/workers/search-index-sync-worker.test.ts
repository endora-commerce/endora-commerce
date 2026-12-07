import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import {
  SEARCH_INDEX_SYNC_QUEUE,
  SEARCH_INDEX_SYNC_SCOPE_REASON,
  SEARCH_INDEX_SYNC_TICK_EVERY_MS,
  SEARCH_INDEX_SYNC_TICK_SCHEDULER_ID,
} from '../services/search-index-sync.js';
import { SEARCH_REINDEX_PORT_WAIT_MS, createSearchReindexPort } from '../services/search-reindex-port.js';
import { SEARCH_REINDEX_ADMIN_WAIT_MS, SearchReindexWorker } from '../services/search-reindex-worker.js';
import { SearchIndexBusy } from '../services/search-index-sync.js';
import type { SearchEventSubscriber } from '../services/search-event-subscriber.js';
import type { SearchIndexer } from '../services/search-indexer.js';
import { createSearchIndexSyncQueue, startSearchIndexSyncWorker } from './search-index-sync-worker.js';

/**
 * The clock of the queued index updates (spec 202, research R-22 item 2) — the command outbox
 * drain's shape: BullMQ stood in for, so what is held is what the module hands it, and no
 * connection is opened. The pass itself is `../services/search-index-sync.test.ts`.
 */

const bull = vi.hoisted(() => ({
  queues: [] as Array<{
    name: string;
    options: Record<string, unknown>;
    upsertJobScheduler: ReturnType<typeof vi.fn>;
    add: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }>,
  workers: [] as Array<{ name: string; processor: () => Promise<unknown>; options: Record<string, unknown> }>,
  scopes: [] as string[],
}));

vi.mock('bullmq', () => ({
  Queue: class {
    readonly upsertJobScheduler = vi.fn(async () => undefined);
    readonly add = vi.fn(async () => ({}));
    readonly close = vi.fn(async () => undefined);
    constructor(
      readonly name: string,
      readonly options: Record<string, unknown>,
    ) {
      bull.queues.push(this);
    }
  },
  Worker: class {
    readonly on = vi.fn();
    constructor(
      readonly name: string,
      readonly processor: () => Promise<unknown>,
      readonly options: Record<string, unknown>,
    ) {
      bull.workers.push(this);
    }
  },
}));

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const original = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return {
    ...original,
    enterSystemScope: vi.fn(async (reason: string, run: () => Promise<unknown>) => {
      bull.scopes.push(reason);
      return run();
    }),
  };
});

const log = (): PlatformLogger => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

/** A Redis stand-in answering the commands an idle or one-product pass sends. */
function fakeRedis(state: { pending: string[] }) {
  return {
    zcard: vi.fn(async (key: string) => (key.endsWith('pending') ? state.pending.length : 0)),
    get: vi.fn(async () => null),
    exists: vi.fn(async () => 0),
    getdel: vi.fn(async () => null),
    set: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 1),
    smembers: vi.fn(async () => []),
    sadd: vi.fn(async () => 0),
    zrem: vi.fn(async () => 1),
    zrange: vi.fn(async () => []),
    eval: vi.fn(async (script: string) => {
      if (script.includes('ZPOPMIN')) {
        const popped = state.pending.flatMap((id) => [id, '1']);
        state.pending = [];
        return popped;
      }
      if (script.includes('SMEMBERS')) return [];
      return 0;
    }),
  };
}

function start(host: { runWorkers: boolean; moduleQueueRedis: unknown }, sync = vi.fn(async () => undefined)) {
  bull.queues.length = 0;
  bull.workers.length = 0;
  bull.scopes.length = 0;
  const attach = vi.fn();
  const closers: Array<() => Promise<void>> = [];
  const logger = log();
  const started = startSearchIndexSyncWorker({
    runWorkers: host.runWorkers,
    moduleQueueRedis: host.moduleQueueRedis as never,
    sync,
    emit: vi.fn(),
    log: logger,
    attach,
    onClose: (close) => closers.push(close),
  });
  return { started, attach, closers, sync, logger };
}

describe('search.index_sync — the worker', () => {
  it('names a queue BullMQ accepts, a 10 s tick and a fixed scheduler id', () => {
    expect(SEARCH_INDEX_SYNC_QUEUE).toBe('search.index_sync');
    expect(SEARCH_INDEX_SYNC_QUEUE).not.toContain(':');
    expect(SEARCH_INDEX_SYNC_TICK_SCHEDULER_ID).toBe('search.index_sync.tick');
    expect(SEARCH_INDEX_SYNC_TICK_EVERY_MS).toBe(10_000);
  });

  it.each([
    ['the process runs no workers', { runWorkers: false, moduleQueueRedis: fakeRedis({ pending: [] }) }],
    ['the composition offers no queue connection', { runWorkers: true, moduleQueueRedis: undefined }],
  ])('builds no consumer and installs no schedule where %s', async (_where, host) => {
    const h = start(host);
    expect(await h.started).toBe(false);
    expect(h.attach).not.toHaveBeenCalled();
    expect(bull.workers).toEqual([]);
    expect(bull.queues).toEqual([]);
  });

  it('marks are queued but this process runs no search worker: one warn at boot says a worker process must run', async () => {
    const h = start({ runWorkers: false, moduleQueueRedis: fakeRedis({ pending: [] }) });
    expect(await h.started).toBe(false);
    const warn = h.logger.warn as ReturnType<typeof vi.fn>;
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatchObject({ module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, searchIndexSyncNoWorker: true });
    expect(warn.mock.calls[0]![1]).toMatch(/search worker process must run/);
  });

  it.each([
    ['inline (no queue connection)', { runWorkers: false, moduleQueueRedis: undefined }],
    ['a process that runs the worker', { runWorkers: true, moduleQueueRedis: fakeRedis({ pending: [] }) }],
  ])('says nothing of a missing worker where %s', async (_where, host) => {
    const h = start(host);
    await h.started;
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it('where searchRunWorkers and a connection: one consumer through ctx.worker, one job at a time, the 10 s scheduler', async () => {
    const h = start({ runWorkers: true, moduleQueueRedis: fakeRedis({ pending: [] }) });
    expect(await h.started).toBe(true);
    expect(bull.workers.map((w) => w.name)).toEqual([SEARCH_INDEX_SYNC_QUEUE]);
    expect(h.attach).toHaveBeenCalledWith(bull.workers[0]);
    expect(bull.workers[0]!.options).toMatchObject({ concurrency: 1 });
    expect(bull.queues.map((q) => q.name)).toEqual([SEARCH_INDEX_SYNC_QUEUE]);
    expect(bull.queues[0]!.upsertJobScheduler.mock.calls).toEqual([
      [SEARCH_INDEX_SYNC_TICK_SCHEDULER_ID, { every: SEARCH_INDEX_SYNC_TICK_EVERY_MS }, { name: 'tick', data: {} }],
    ]);
    await Promise.all(h.closers.map((close) => close()));
    expect(bull.queues[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('a job over an empty set enters no system scope and writes nothing', async () => {
    const h = start({ runWorkers: true, moduleQueueRedis: fakeRedis({ pending: [] }) });
    await h.started;
    await bull.workers[0]!.processor();
    expect(bull.scopes).toEqual([]);
    expect(h.sync).not.toHaveBeenCalled();
  });

  it('a job over a non-empty set runs one pass inside enterSystemScope', async () => {
    const productId = '0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b';
    const state = { pending: [productId] };
    const h = start({ runWorkers: true, moduleQueueRedis: fakeRedis(state) });
    await h.started;
    await bull.workers[0]!.processor();
    expect(bull.scopes).toEqual([SEARCH_INDEX_SYNC_SCOPE_REASON]);
    expect((h.sync.mock.calls as unknown as unknown[][]).map((call) => call[0])).toEqual([[productId]]);
  });

  it('the producer queue a wake adds to is the same queue name', () => {
    bull.queues.length = 0;
    createSearchIndexSyncQueue({} as never);
    expect(bull.queues.map((q) => q.name)).toEqual([SEARCH_INDEX_SYNC_QUEUE]);
  });
});

describe('searchReindexPort', () => {
  it('reindexProducts marks the products (an organisation merge announces no per-product event)', async () => {
    const markProducts = vi.fn(async () => undefined);
    const port = createSearchReindexPort({
      emFactory: () => ({}) as EntityManager,
      indexer: {} as SearchIndexer,
      subscriber: { markProducts } as unknown as SearchEventSubscriber,
      exclusive: vi.fn(),
    });
    await port.reindexProducts(['p1', 'p2']);
    expect(markProducts.mock.calls).toEqual([[['p1', 'p2'], 'organization.merge']]);
  });

  it('reindexAll answers the document count of every channel', async () => {
    const reindexAllChannels = vi.fn(async () => [
      { channelCode: 'a', indexUid: 'products_a', documentCount: 3 },
      { channelCode: 'b', indexUid: 'products_b', documentCount: 4 },
    ]);
    const leases: Array<{ reason: string; waitMs: number | undefined; reindexedInside: boolean }> = [];
    const port = createSearchReindexPort({
      emFactory: () => ({}) as EntityManager,
      indexer: { reindexAllChannels } as unknown as SearchIndexer,
      subscriber: {} as SearchEventSubscriber,
      exclusive: async (reason, work, options) => {
        const before = reindexAllChannels.mock.calls.length;
        const value = await work({ isLeaseLost: () => false });
        leases.push({ reason, waitMs: options?.waitMs, reindexedInside: reindexAllChannels.mock.calls.length > before });
        return value;
      },
    });
    expect(await port.reindexAll()).toEqual({ documentCount: 7 });
    // Spec 202 (review checkpoint 4, W3): under the index-sync lease, waiting up to 5 minutes.
    expect(leases).toEqual([{ reason: 'search: full reindex (searchReindexPort)', waitMs: SEARCH_REINDEX_PORT_WAIT_MS, reindexedInside: true }]);
    expect(SEARCH_REINDEX_PORT_WAIT_MS).toBe(300_000);
  });

  it('reindexAll does not reindex when the lease is busy, and says so', async () => {
    const reindexAllChannels = vi.fn();
    const port = createSearchReindexPort({
      emFactory: () => ({}) as EntityManager,
      indexer: { reindexAllChannels } as unknown as SearchIndexer,
      subscriber: {} as SearchEventSubscriber,
      exclusive: async () => {
        throw new SearchIndexBusy('search: full reindex (searchReindexPort)', 300_000);
      },
    });
    await expect(port.reindexAll()).rejects.toMatchObject({ name: 'SearchIndexBusy' });
    expect(reindexAllChannels).not.toHaveBeenCalled();
  });
});

describe('SearchReindexWorker — the admin button and the sweep', () => {
  it('reindexes under the index-sync lease, waiting 30 s by default and what the caller says otherwise', async () => {
    const reindexAllChannels = vi.fn(async () => [{ channelCode: 'a', indexUid: 'products_a', documentCount: 3 }]);
    const waits: Array<number | undefined> = [];
    const worker = new SearchReindexWorker({
      emFactory: () => ({}) as EntityManager,
      indexer: { reindexAllChannels } as unknown as SearchIndexer,
      exclusive: async (_reason, work, options) => {
        waits.push(options?.waitMs);
        return work({ isLeaseLost: () => false });
      },
    });
    expect(await worker.reindex()).toEqual({ channelsReindexed: 1, documentCount: 3 });
    await worker.reindex({ waitMs: 0 });
    expect(waits).toEqual([SEARCH_REINDEX_ADMIN_WAIT_MS, 0]);
    expect(SEARCH_REINDEX_ADMIN_WAIT_MS).toBe(30_000);
  });
});
