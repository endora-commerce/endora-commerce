import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { KeptCustomerNoteService } from '../services/kept-customer-note-service.js';

/**
 * The clock of the notes of anonymized customers (issue #3938), once a day. BullMQ only ticks: which notes are
 * left is read from the orders, so a lost tick loses nothing.
 */
export const KEPT_CUSTOMER_NOTE_QUEUE = 'orders.kept-customer-notes';
export const KEPT_CUSTOMER_NOTE_SCHEDULER_ID = 'orders.kept-customer-notes';
/** Once a day. */
export const KEPT_CUSTOMER_NOTE_EVERY_MS = 24 * 60 * 60 * 1000;

export const KEPT_CUSTOMER_NOTE_SCOPE_REASON = 'orders: put away the notes of anonymized customers';

export interface KeptCustomerNoteWorkerDeps {
  readonly notes: () => Pick<KeptCustomerNoteService, 'hasWork' | 'sweep'>;
  readonly log: PlatformLogger;
}

/**
 * One tick. The question is asked outside any scope; one that cannot be answered counts as yes. A failed run
 * fails its job, and the next tick finds what is left.
 */
export async function runKeptCustomerNoteTick(deps: KeptCustomerNoteWorkerDeps, now: Date = new Date()): Promise<void> {
  let hasWork = true;
  try {
    hasWork = await deps.notes().hasWork();
  } catch (error) {
    rethrowIfModuleDisabled(error);
  }
  if (!hasWork) return;
  try {
    const done = await enterSystemScope(KEPT_CUSTOMER_NOTE_SCOPE_REASON, () => deps.notes().sweep(now));
    if (done > 0) deps.log.info({ done }, 'orders: notes of anonymized customers put away');
  } catch (error) {
    rethrowIfModuleDisabled(error);
    deps.log.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'orders: putting away the notes of anonymized customers failed; the next tick retries',
    );
    throw error;
  }
}

/** Installs the schedule and its consumer where this process consumes queues; answers whether it did. */
export async function startKeptCustomerNotes(
  input: KeptCustomerNoteWorkerDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker) => void;
    readonly onClose: (close: () => Promise<void>) => void;
  },
): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis: connection } = input;
  if (!processRunsWorkers || connection === undefined) return false;
  const queue = new Queue(KEPT_CUSTOMER_NOTE_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(() => queue.close());
  input.attach(new Worker(KEPT_CUSTOMER_NOTE_QUEUE, () => runKeptCustomerNoteTick(input), { connection, concurrency: 1 }));
  await queue.upsertJobScheduler(
    KEPT_CUSTOMER_NOTE_SCHEDULER_ID,
    { every: KEPT_CUSTOMER_NOTE_EVERY_MS },
    { name: 'sweep', data: {} },
  );
  return true;
}
