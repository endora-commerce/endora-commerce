import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { CUSTOMER_TEXT_ERASURE_REASON, type CustomerTextErasureService } from '../services/customer-text-erasure-service.js';

/**
 * The daily clock of the removal of anonymised customers' texts (issue #3914): the accounts the
 * event did not reach. As with the expiry sweep, BullMQ holds the schedule and nothing else — what
 * is due is read from the tables on every tick — the consumer goes through `ctx.worker`, so no
 * tick runs while the module is off, and the scope is entered only when an account is left to ask
 * about.
 */
export const CUSTOMER_TEXT_ERASURE_QUEUE = 'quote_requests.customer-text-erasure';
export const CUSTOMER_TEXT_ERASURE_EVERY_MS = 24 * 60 * 60 * 1000;

export type CustomerTextErasureJobData = Record<string, never>;

export interface CustomerTextErasureTickDeps {
  readonly erasure: Pick<CustomerTextErasureService, 'hasWork' | 'reconcile'>;
  readonly log: PlatformLogger;
}

/** One tick. A failed pass is logged, not re-thrown: the next tick reads the same rows again. */
export async function runCustomerTextErasureTick(deps: CustomerTextErasureTickDeps): Promise<void> {
  try {
    if (!(await deps.erasure.hasWork())) return;
    await enterSystemScope(CUSTOMER_TEXT_ERASURE_REASON, () => deps.erasure.reconcile());
  } catch (error) {
    rethrowIfModuleDisabled(error);
    deps.log.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'quote_requests: removing the texts of anonymised customers failed; the next tick retries',
    );
  }
}

/** Build the consumer and install the schedule, where the host says this process runs one. */
export async function startCustomerTextErasure(
  input: CustomerTextErasureTickDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker<CustomerTextErasureJobData>) => void;
    readonly onClose: (close: () => Promise<void>) => void;
  },
): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis: connection } = input;
  if (!processRunsWorkers || connection === undefined) return false;
  const queue = new Queue<CustomerTextErasureJobData>(CUSTOMER_TEXT_ERASURE_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker<CustomerTextErasureJobData>(CUSTOMER_TEXT_ERASURE_QUEUE, () => runCustomerTextErasureTick(input), {
      connection,
      concurrency: 1,
    }),
  );
  await queue.upsertJobScheduler(CUSTOMER_TEXT_ERASURE_QUEUE, { every: CUSTOMER_TEXT_ERASURE_EVERY_MS }, { name: 'sweep', data: {} });
  return true;
}
