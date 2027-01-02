import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { ErasurePassRegistry } from '../kernel/erasure-pass.js';

/**
 * The daily clock of the erasure passes whose module is off (issue #3915,
 * Constitution XVII and X). One clock for every module: the job carries no
 * data, and what is due is read from the tables, so a lost tick loses nothing.
 * With every module on, a tick reads presence from memory and ends.
 */
export const ERASURE_WHILE_OFF_QUEUE = 'platform.erasure-while-off';
export const ERASURE_WHILE_OFF_EVERY_MS = 24 * 60 * 60_000;

/** Starts the consumer and its schedule where this process runs workers. Answers whether it did. */
export async function startErasureWhileOff(input: {
  readonly passes: Pick<ErasurePassRegistry, 'runWhileOff'>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis: connection } = input;
  if (!processRunsWorkers || connection === undefined) return false;
  const queue = new Queue(ERASURE_WHILE_OFF_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(() => queue.close());
  input.attach(new Worker(ERASURE_WHILE_OFF_QUEUE, () => input.passes.runWhileOff(), { connection, concurrency: 1 }));
  await queue.upsertJobScheduler(ERASURE_WHILE_OFF_QUEUE, { every: ERASURE_WHILE_OFF_EVERY_MS }, { name: 'tick', data: {} });
  return true;
}
