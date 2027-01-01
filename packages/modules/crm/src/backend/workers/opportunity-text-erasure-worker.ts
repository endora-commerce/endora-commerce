import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { ErasurePassHandle } from '@endora-commerce/platform/kernel';

/**
 * The daily clock of the removal of texts after an anonymisation (issue #3914): what the event did
 * not reach. BullMQ holds the schedule and nothing else: what is due is read from the tables on
 * every tick. A tick runs the module's erasure passes, which do nothing while the module is off:
 * the platform runs them then (issue #3915).
 */
export const OPPORTUNITY_TEXT_ERASURE_QUEUE = 'crm-opportunity-text-erasure';
export const OPPORTUNITY_TEXT_ERASURE_EVERY_MS = 24 * 60 * 60 * 1000;

/** Build the consumer and install the schedule, where the host says this process runs one. */
export async function startOpportunityTextErasure(input: {
  readonly passes: ReadonlyArray<Pick<ErasurePassHandle, 'runOnce'>>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis: connection } = input;
  if (!processRunsWorkers || connection === undefined) return false;
  const queue = new Queue(OPPORTUNITY_TEXT_ERASURE_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(new Worker(OPPORTUNITY_TEXT_ERASURE_QUEUE, async () => {
    for (const pass of input.passes) await pass.runOnce();
  }, { connection, concurrency: 1 }));
  await queue.upsertJobScheduler(OPPORTUNITY_TEXT_ERASURE_QUEUE, { every: OPPORTUNITY_TEXT_ERASURE_EVERY_MS }, { name: 'sweep', data: {} });
  return true;
}
