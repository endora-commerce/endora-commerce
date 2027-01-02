import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { ErasurePassHandle } from '@endora-commerce/platform/kernel';

/**
 * The daily clock of the erasure (issue #3942, Constitution X). The job carries no data: what is due
 * is read from the tables at every tick, so a lost tick loses nothing. A
 * tick runs the module's pass, which does nothing while the module is off: the platform runs it then.
 */
export const CUSTOMER_ERASURE_QUEUE = 'shopping_lists.customer-erasure';
const DAY_MS = 24 * 60 * 60_000;

/** Starts the consumer and its schedule where this process runs workers. Answers whether it did. */
export async function startCustomerErasure(input: {
  readonly pass: Pick<ErasurePassHandle, 'runOnce'>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis: connection } = input;
  if (!processRunsWorkers || connection === undefined) return false;
  const queue = new Queue(CUSTOMER_ERASURE_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(() => queue.close());
  input.attach(new Worker(CUSTOMER_ERASURE_QUEUE, () => input.pass.runOnce(), { connection, concurrency: 1 }));
  await queue.upsertJobScheduler(CUSTOMER_ERASURE_QUEUE, { every: DAY_MS }, { name: 'tick', data: {} });
  return true;
}
