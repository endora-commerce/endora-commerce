import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { CUSTOMER_ERASURE_SCOPE_REASON, type ShoppingListsCustomerErasureService } from '../services/customer-erasure.service.js';

/**
 * The daily clock of the erasure (issue #3942, Constitution X). The job carries no data: what is due
 * is read from the tables at every tick, so a lost tick loses nothing.
 */
export const CUSTOMER_ERASURE_QUEUE = 'shopping_lists.customer-erasure';
const DAY_MS = 24 * 60 * 60_000;

export interface CustomerErasureJobDeps {
  /** Whether this module is present — the platform's one answer, on both axes. */
  readonly isPresent: () => boolean;
  readonly erasure: Pick<ShoppingListsCustomerErasureService, 'hasWork' | 'reconcile'>;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/**
 * One tick. Presence first (Constitution XVII), then the question outside any scope — one that cannot
 * be answered counts as yes — and only then the system scope, whose entry writes an audit row. A
 * failed pass is logged; the next tick is the retry.
 */
export async function runCustomerErasureJob(deps: CustomerErasureJobDeps): Promise<void> {
  if (!deps.isPresent()) return;
  let hasWork = true;
  try {
    hasWork = await deps.erasure.hasWork();
  } catch (error) {
    rethrowIfModuleDisabled(error);
  }
  if (!hasWork) return;
  try {
    await enterSystemScope(CUSTOMER_ERASURE_SCOPE_REASON, () => deps.erasure.reconcile());
  } catch (error) {
    rethrowIfModuleDisabled(error);
    deps.log.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'shopping_lists: the erasure for anonymised customers failed; the next tick retries',
    );
  }
}

/** Starts the consumer and its schedule where this process runs workers. Answers whether it did. */
export async function startCustomerErasure(input: {
  readonly deps: CustomerErasureJobDeps;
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
  input.attach(new Worker(CUSTOMER_ERASURE_QUEUE, () => runCustomerErasureJob(input.deps), { connection, concurrency: 1 }));
  await queue.upsertJobScheduler(CUSTOMER_ERASURE_QUEUE, { every: DAY_MS }, { name: 'tick', data: {} });
  return true;
}
