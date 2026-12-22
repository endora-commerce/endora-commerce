import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/**
 * The `product-reviews-maintenance` clock (`specs/215-product-reviews/` research R-10, R-15, R-30,
 * Constitution X), in the shape of `forms-maintenance`.
 *
 * **BullMQ is the clock and nothing more.** One module-wide Job Scheduler fires once a day and its
 * job carries no data: what is due is read from the tables, so a flushed Redis loses a run and never
 * a deletion. Every pass is idempotent, so two worker processes ticking at once cost a little work
 * and change nothing.
 *
 * **One run, four passes**, in order: **erasure reconciliation** (the accounts anonymised while the
 * subscriber could not hear it), **drift repair** of the rating summaries, **retention**, and the
 * **settings check**, which drops the storefront's cached reviews when the module's channel settings
 * differ from the ones it last saw (a change made while no subscriber heard it). The erasure comes
 * first because it is what a person is owed.
 */

export const PRODUCT_REVIEWS_MAINTENANCE_QUEUE = 'product-reviews-maintenance';
export const PRODUCT_REVIEWS_MAINTENANCE_SCHEDULER_ID = PRODUCT_REVIEWS_MAINTENANCE_QUEUE;
/** Once a day. */
export const PRODUCT_REVIEWS_MAINTENANCE_EVERY_MS = 24 * 60 * 60_000;

export const PRODUCT_REVIEWS_ERASURE_SCOPE_REASON =
  'product_reviews: erase the personal data of anonymised customer accounts';
export const PRODUCT_REVIEWS_DRIFT_SCOPE_REASON = 'product_reviews: repair the rating summaries that drifted';
export const PRODUCT_REVIEWS_RETENTION_SCOPE_REASON = 'product_reviews: delete the data past its retention period';
export const PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_SCOPE_REASON =
  'product_reviews: drop the cached storefront reviews after a change of the channel settings';

export type ProductReviewsMaintenanceJobData = Record<string, never>;

/** One pass of a run: a yes-or-no probe outside any scope, and the work inside the system scope. */
export interface ProductReviewsMaintenancePass {
  readonly scopeReason: string;
  /** Whether {@link run} could do anything at `now` — yes or no, and nothing else about the rows. */
  hasWork(now: Date): Promise<boolean>;
  run(now: Date): Promise<unknown>;
}

export interface ProductReviewsMaintenanceJobDeps {
  /** Whether this module is present — the platform's one answer, on both axes. */
  readonly isPresent: () => boolean;
  readonly erasure: ProductReviewsMaintenancePass;
  readonly drift: ProductReviewsMaintenancePass;
  readonly retention: ProductReviewsMaintenancePass;
  readonly settingsFingerprint: ProductReviewsMaintenancePass;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/**
 * One run. For each pass: **presence first**, outside any `try` (Constitution XVII — a module that is
 * off asks its tables nothing, and the first run after the return finds what accumulated), then the
 * probe, outside any scope — a question that cannot be answered counts as yes — and only then the
 * system scope, whose entry writes an audit row: an idle installation writes none.
 *
 * A failed pass is logged and not re-thrown: the next run is the retry. A module switched off
 * underneath a pass is the exception.
 */
export async function runProductReviewsMaintenanceJob(
  deps: ProductReviewsMaintenanceJobDeps,
  now: Date = new Date(),
): Promise<void> {
  const run = async (pass: ProductReviewsMaintenancePass): Promise<void> => {
    let hasWork = true;
    try {
      hasWork = await pass.hasWork(now);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      hasWork = true;
    }
    if (!hasWork) return;
    try {
      // There is no request behind a run, and every pass is platform-wide by design.
      await enterSystemScope(pass.scopeReason, () => pass.run(now));
    } catch (error) {
      rethrowIfModuleDisabled(error);
      deps.log.warn(
        { pass: pass.scopeReason, error: error instanceof Error ? error.message : String(error) },
        'product_reviews: a maintenance pass failed; the next run retries',
      );
    }
  };

  for (const pass of [deps.erasure, deps.drift, deps.retention, deps.settingsFingerprint]) {
    if (!deps.isPresent()) return;
    await run(pass);
  }
}

export function createProductReviewsMaintenanceQueue(redis: Redis): Queue<ProductReviewsMaintenanceJobData> {
  return new Queue<ProductReviewsMaintenanceJobData>(PRODUCT_REVIEWS_MAINTENANCE_QUEUE, {
    connection: redis,
    // A run is worth nothing once it has run: a short tail, and no history beyond it.
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
}

/** Install the module-wide schedule. Idempotent by scheduler id, so safe on every boot of every worker process. */
export async function ensureProductReviewsMaintenanceSchedule(
  queue: Pick<Queue<ProductReviewsMaintenanceJobData>, 'upsertJobScheduler'>,
): Promise<void> {
  await queue.upsertJobScheduler(
    PRODUCT_REVIEWS_MAINTENANCE_SCHEDULER_ID,
    { every: PRODUCT_REVIEWS_MAINTENANCE_EVERY_MS },
    { name: 'tick', data: {} },
  );
}

/**
 * Build and start the consumer — where the host says this process runs one
 * (`processRunsWorkers`) **and** offers a connection (`moduleQueueRedis`). The shared test server
 * says neither, builds nothing, and its tests drive {@link runProductReviewsMaintenanceJob} directly.
 *
 * `attach` is the platform's worker seam — `ctx.worker` — which stops the consumer with the module
 * and leaves a tick taken while it is off waiting; `onClose` registers the queue's own shutdown.
 * Answers whether a consumer was started.
 */
export async function startProductReviewsMaintenance(input: {
  readonly deps: ProductReviewsMaintenanceJobDeps;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<ProductReviewsMaintenanceJobData>) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = createProductReviewsMaintenanceQueue(moduleQueueRedis);
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    // One tick at a time per process: a second concurrent pass would only find the first's work done.
    new Worker<ProductReviewsMaintenanceJobData>(PRODUCT_REVIEWS_MAINTENANCE_QUEUE, () => runProductReviewsMaintenanceJob(input.deps), {
      connection: moduleQueueRedis,
      concurrency: 1,
    }),
  );
  await ensureProductReviewsMaintenanceSchedule(queue);
  return true;
}
