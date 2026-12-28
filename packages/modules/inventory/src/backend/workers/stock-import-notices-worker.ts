import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { StockImportNotices, StockImportNoticesQueue } from '../services/stock-import-notices.js';

/**
 * The messages of a stock import, sent from a queue (issue #3589, Constitution X): one job for the
 * low-stock message of a file and one for the customers who wait, so that a customer's message that is
 * tried again does not send the operator's again. A job holds product ids and no customer data. Attached with `ctx.worker`, so it
 * stops with the module, and built only where the host says that this process consumes queues.
 */
export const STOCK_IMPORT_NOTICES_QUEUE = 'inventory.stock-import-notices';
const JOB = 'notify';
const SCOPE_REASON = 'inventory: tell what a stock import changed';

export function createStockImportNoticesQueue(redis: Redis | undefined): StockImportNoticesQueue & { close(): Promise<void> } {
  let queue: Queue<StockImportNotices> | undefined;
  return {
    async add(notices) {
      if (redis === undefined) return false;
      queue ??= new Queue<StockImportNotices>(STOCK_IMPORT_NOTICES_QUEUE, {
        connection: redis,
        defaultJobOptions: {
          removeOnComplete: true,
          removeOnFail: { count: 100 },
          attempts: 5,
          backoff: { type: 'exponential', delay: 10_000 },
        },
      });
      const { importId, lowered, restocked } = notices;
      const jobs = [
        { part: 'low-stock', data: { importId, lowered, restocked: [] } },
        { part: 'restocked', data: { importId, lowered: [], restocked } },
      ].filter(({ data }) => data.lowered.length + data.restocked.length > 0);
      await queue.addBulk(jobs.map(({ part, data }) => ({ name: JOB, data, opts: { jobId: `import-${importId}-${part}` } })));
      return true;
    },
    async close() {
      await queue?.close();
      queue = undefined;
    },
  };
}

/** Answers whether a consumer was started. */
export function startStockImportNotices(input: {
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  /** Answers what failed; the job is tried again when anything did. */
  readonly deliver: (notices: StockImportNotices) => Promise<unknown[]>;
  readonly log: PlatformLogger;
  readonly attach: (worker: Worker<StockImportNotices>) => void;
}): boolean {
  if (!input.processRunsWorkers || input.moduleQueueRedis === undefined) return false;
  const worker = new Worker<StockImportNotices>(
    STOCK_IMPORT_NOTICES_QUEUE,
    (job) =>
      enterSystemScope(SCOPE_REASON, async () => {
        const [failure] = await input.deliver(job.data);
        if (failure !== undefined) throw failure;
      }),
    { connection: input.moduleQueueRedis, concurrency: 1 },
  );
  worker.on('failed', (job, err) => {
    input.log.error(
      { err, importId: job?.data.importId, attemptsMade: job?.attemptsMade },
      'inventory: the messages of a stock import were not all sent',
    );
  });
  input.attach(worker);
  return true;
}
