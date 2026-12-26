import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * The clock of the automatic invoices that wait for a return to be settled
 * (issue #2903), shaped as the cart abandonment sweep is.
 *
 * A finished return issues its order's waiting invoice at once, on its event.
 * This pass is what makes the wait safe: it issues the invoice when the
 * settlement was dropped rather than finished, when the event was lost with
 * its process, and when issuing failed.
 *
 * **BullMQ is the clock and nothing more.** One module-wide Job Scheduler, a
 * job with no data: which orders wait is read from `invoice_deferred_issues`
 * on every tick, so a flushed Redis loses a tick and never an invoice.
 *
 * **Idempotent.** Issuing is one per order, and holds the order's returns
 * lock, so a repeated or concurrent pass issues nothing twice.
 *
 * **An idle tick enters no scope**: it asks one boolean outside any and opens
 * the system scope only when an order waits.
 */
export const DEFERRED_INVOICE_SWEEP_QUEUE = 'invoices.deferred.sweep';
export const DEFERRED_INVOICE_SWEEP_SCHEDULER_ID = 'invoices.deferred.sweep';
/** Every fifteen minutes: the event issues at once, so this is only how late a lost one is. */
export const DEFERRED_INVOICE_SWEEP_EVERY_MS = 15 * 60 * 1000;
export const DEFERRED_INVOICE_SWEEP_SCOPE_REASON = 'invoices: deferred invoice sweep';

export interface DeferredInvoiceSweepDeps {
  readonly hasWaiting: () => Promise<boolean>;
  readonly resumeAll: () => Promise<void>;
  readonly log: PlatformLogger;
}

/** One pass inside the scope. A failure is logged: the next tick is the retry, over the same rows. */
function sweepTick(deps: DeferredInvoiceSweepDeps): () => Promise<void> {
  return async () => {
    try {
      await deps.resumeAll();
    } catch (error) {
      rethrowIfModuleDisabled(error);
      deps.log.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'invoices: the deferred invoice sweep failed; the next tick retries',
      );
    }
  };
}

/** What BullMQ invokes for one job. A question that cannot be answered counts as yes. */
export async function runDeferredInvoiceSweepTick(deps: DeferredInvoiceSweepDeps): Promise<void> {
  let hasWork = true;
  try {
    hasWork = await deps.hasWaiting();
  } catch (error) {
    rethrowIfModuleDisabled(error);
  }
  if (!hasWork) return;
  await enterSystemScope(DEFERRED_INVOICE_SWEEP_SCOPE_REASON, sweepTick(deps));
}

/**
 * Build and start the consumer and install its schedule — where the host says
 * this process consumes queues and offers a connection to build one on.
 * Answers whether a consumer was started.
 */
export async function startDeferredInvoiceSweep(
  input: DeferredInvoiceSweepDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker) => void;
    readonly onClose: (close: () => Promise<void>) => void;
    /** BullMQ's key prefix, for a test that shares a Redis. */
    readonly queuePrefix?: string;
  },
): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const connection = {
    connection: moduleQueueRedis,
    ...(input.queuePrefix !== undefined ? { prefix: input.queuePrefix } : {}),
  };
  const queue = new Queue(DEFERRED_INVOICE_SWEEP_QUEUE, {
    ...connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker(DEFERRED_INVOICE_SWEEP_QUEUE, () => runDeferredInvoiceSweepTick(input), { ...connection, concurrency: 1 }),
  );
  // Idempotent by scheduler id, so every worker process may call it on every boot.
  await queue.upsertJobScheduler(
    DEFERRED_INVOICE_SWEEP_SCHEDULER_ID,
    { every: DEFERRED_INVOICE_SWEEP_EVERY_MS },
    { name: 'sweep', data: {} },
  );
  return true;
}
