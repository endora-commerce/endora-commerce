import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { SearchIndexProductsSyncedEvent } from '@endora-commerce/contracts';
import { enterSystemScope, type PlatformLogger } from '@endora-commerce/platform/kernel';
import {
  SEARCH_INDEX_SYNC_QUEUE,
  SEARCH_INDEX_SYNC_TICK_EVERY_MS,
  SEARCH_INDEX_SYNC_TICK_SCHEDULER_ID,
  createRedisSearchIndexSyncStore,
  runSearchIndexSyncPass,
  type SearchIndexSyncPassDeps,
  type SearchIndexSyncPassResult,
} from '../services/search-index-sync.js';
import { searchErrorFields } from '../services/search-error-detail.js';

/**
 * The clock of `search`'s queued index updates (spec 202, research R-22 item 2; Principle X) — the
 * command outbox drain's shape (`platform/src/commands/outbox/drain-worker.ts`).
 *
 * **BullMQ is the clock and nothing more.** One job scheduler ticks every ten seconds, and a mark
 * enqueues one deduplicated wake on the same queue (`createThrottledWake`); neither job carries
 * data. What is due is read from the pending set on every job, so a lost job loses a tick and never
 * a product.
 *
 * **One job at a time per process, one pass at a time overall.** `concurrency: 1`, and the pass
 * holds a Redis lease, so two worker processes never drain together.
 *
 * **An idle job enters no scope.** It reads the backlog with no tenant context and opens the system
 * scope only when there is something to write — the scope is opened here, beside `new Worker`, so
 * `check:entry-scope` sees it one hop from the processor.
 *
 * Attached through `ctx.worker` (`module-composition.md` §5), so the work gate refuses a job while
 * `search` is off and the fetch gate pauses the worker; marks already pending stay in Redis and
 * drain on re-enable. Built only where `searchRunWorkers` and a queue connection (`moduleQueueRedis`)
 * are both there; the shared test server has neither, and a test drives `runSearchIndexSyncPass`.
 */

export type SearchIndexSyncJobData = Record<string, never>;

/** One job: one pass, its work inside the platform system scope. */
export async function runSearchIndexSyncJob(
  deps: Omit<SearchIndexSyncPassDeps, 'enterScope'>,
): Promise<SearchIndexSyncPassResult> {
  return runSearchIndexSyncPass({
    ...deps,
    enterScope: (reason, run) => enterSystemScope(reason, run),
  });
}

/** The queue a wake is added to and the scheduler is installed on. `prefix` is BullMQ's key prefix. */
export function createSearchIndexSyncQueue(redis: Redis, prefix?: string): Queue<SearchIndexSyncJobData> {
  return new Queue<SearchIndexSyncJobData>(SEARCH_INDEX_SYNC_QUEUE, {
    connection: redis,
    ...(prefix !== undefined ? { prefix } : {}),
    defaultJobOptions: { removeOnComplete: true, removeOnFail: { count: 100 } },
  });
}

/**
 * Build and start the consumer where this process runs `search`'s workers and the composition
 * offers a queue connection. `attach` is `ctx.worker`; `onClose` registers the queue's shutdown.
 * Answers whether a consumer was started.
 */
export async function startSearchIndexSyncWorker(input: {
  readonly runWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  /** `SearchIndexer.syncProducts` over a fresh EntityManager, with the pass's lease as its guard. */
  readonly sync: SearchIndexSyncPassDeps['sync'];
  /** Applies a deferred index settings rewrite under the pass's lease. */
  readonly refreshSettings?: SearchIndexSyncPassDeps['refreshSettings'];
  /** Dispatches `search.index.products_synced`. */
  readonly emit: (event: SearchIndexProductsSyncedEvent) => void;
  readonly log: PlatformLogger;
  readonly attach: (worker: Worker<SearchIndexSyncJobData>) => void;
  readonly onClose: (close: () => Promise<void>) => void;
  readonly queuePrefix?: string;
  readonly keyPrefix?: string;
}): Promise<boolean> {
  const redis = input.moduleQueueRedis;
  if (redis !== undefined && !input.runWorkers) {
    // Marks go to Redis here (queued mode), and nothing in this process drains them. Correct for
    // an API-only process beside a worker process; the index never updates if no process runs one.
    input.log.warn(
      { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, searchIndexSyncNoWorker: true },
      'search: index updates are queued in Redis and this process runs no search worker; a search worker process must ' +
        'run (a process in the worker role), or the storefront search index stops following the catalogue',
    );
  }
  if (!input.runWorkers || redis === undefined) return false;
  const deps: Omit<SearchIndexSyncPassDeps, 'enterScope'> = {
    store: createRedisSearchIndexSyncStore(redis, input.keyPrefix !== undefined ? { keyPrefix: input.keyPrefix } : {}),
    sync: input.sync,
    ...(input.refreshSettings !== undefined ? { refreshSettings: input.refreshSettings } : {}),
    emit: input.emit,
    log: input.log,
  };
  const worker = new Worker<SearchIndexSyncJobData>(SEARCH_INDEX_SYNC_QUEUE, () => runSearchIndexSyncJob(deps), {
    connection: redis,
    concurrency: 1,
    ...(input.queuePrefix !== undefined ? { prefix: input.queuePrefix } : {}),
  });
  // `ctx.worker` logs a failed job with pino's error serializer; this line adds what that one
  // leaves out — Meilisearch's task error, the index, the HTTP response, every nested cause.
  worker.on('failed', (job, error) => {
    input.log.error(
      { module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, jobId: job?.id, jobName: job?.name, ...searchErrorFields(error) },
      'search: an index sync job failed; its products stay pending and the next tick retries',
    );
  });
  input.attach(worker);
  const queue = createSearchIndexSyncQueue(redis, input.queuePrefix);
  input.onClose(async () => {
    await queue.close();
  });
  // Idempotent by scheduler id: every boot of every worker process upserts the same one.
  await queue.upsertJobScheduler(
    SEARCH_INDEX_SYNC_TICK_SCHEDULER_ID,
    { every: SEARCH_INDEX_SYNC_TICK_EVERY_MS },
    { name: 'tick', data: {} },
  );
  return true;
}
