import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { ErasurePassHandle } from '@endora-commerce/platform/kernel';

/**
 * The daily clock of the removal of anonymised customers' texts (issue #3914): the accounts the
 * event did not reach. BullMQ holds the schedule and nothing else: what is due is read from the
 * tables on every tick. A tick runs the module's erasure pass, which does nothing while the module
 * is off: the platform runs it then (issue #3915).
 */
export const CUSTOMER_TEXT_ERASURE_QUEUE = 'quote_requests.customer-text-erasure';
export const CUSTOMER_TEXT_ERASURE_EVERY_MS = 24 * 60 * 60 * 1000;

/** Build the consumer and install the schedule, where the host says this process runs one. */
export async function startCustomerTextErasure(input: {
  readonly pass: Pick<ErasurePassHandle, 'runOnce'>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis: connection } = input;
  if (!processRunsWorkers || connection === undefined) return false;
  const queue = new Queue(CUSTOMER_TEXT_ERASURE_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(new Worker(CUSTOMER_TEXT_ERASURE_QUEUE, () => input.pass.runOnce(), { connection, concurrency: 1 }));
  await queue.upsertJobScheduler(CUSTOMER_TEXT_ERASURE_QUEUE, { every: CUSTOMER_TEXT_ERASURE_EVERY_MS }, { name: 'sweep', data: {} });
  return true;
}
