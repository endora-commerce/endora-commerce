import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type ErasurePassHandle } from '@endora-commerce/platform/kernel';
import type { ReverifyReport, ReverifyRequest } from '../services/reverification.service.js';

/**
 * The `product-reviews-maintenance` clock (`specs/215-product-reviews/` research R-10, R-15, R-30,
 * Constitution X), in the shape of `forms-maintenance`.
 *
 * **BullMQ is the clock and nothing more.** One module-wide Job Scheduler fires once a day and its
 * tick carries no data: what is due is read from the tables, so a flushed Redis loses a run and never
 * a deletion. Every pass is idempotent, so two worker processes ticking at once cost a little work
 * and change nothing.
 *
 * **One run, five passes**, in order: the **erasure pass** (`ctx.erasurePass`: the anonymised
 * accounts whose event nobody heard here), **drift repair** of the rating summaries, **retention**, the **re-check
 * of purchases** whose events nobody heard (R-5a), and the **settings check**, which drops the storefront's cached reviews when the module's channel settings
 * differ from the ones it last saw (a change made while no subscriber heard it). The erasure comes
 * first because it is what a person is owed.
 *
 * **The same queue re-checks a purchase after an event** of `orders`, `payments` or `returns`: a
 * subscriber, which may run in a customer's request, only enqueues `{ trigger, orderId }`
 * ({@link createReverifyProducer}), and the worker decides in the system scope. That scope is entered
 * here and nowhere else, under {@link PRODUCT_REVIEWS_REVERIFY_SCOPE_REASON}.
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

export const PRODUCT_REVIEWS_REVERIFY_SCOPE_REASON =
  'product_reviews: re-check the purchases behind the verified reviews';

export const PRODUCT_REVIEWS_REVERIFY_JOB = 'reverify';
/**
 * A review being written while its order changes commits after the event: the wait lets it land. Well
 * inside the minute a badge has to follow its order in (SC-011).
 */
const REVERIFY_DELAY_MS = 5_000;
/** About an hour in all: past it, the daily run is the net. */
const REVERIFY_ATTEMPTS = 8;
const REVERIFY_BACKOFF = { type: 'exponential', delay: 30_000 } as const;

/** Nothing for the daily tick; the order and what happened to it for a re-check. */
export type ProductReviewsMaintenanceJobData = Record<string, never> | ReverifyRequest;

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
  /** `ctx.erasurePass`' handle. The platform runs it while this module is off. */
  readonly erasure: Pick<ErasurePassHandle, 'runOnce'>;
  readonly drift: ProductReviewsMaintenancePass;
  readonly retention: ProductReviewsMaintenancePass;
  readonly reverification: ProductReviewsMaintenancePass & {
    /** The reviews one order's event is about. */
    onOrderEvent(request: ReverifyRequest): Promise<ReverifyReport>;
  };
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

  if (!deps.isPresent()) return;
  await deps.erasure.runOnce(now);
  for (const pass of [deps.drift, deps.retention, deps.reverification, deps.settingsFingerprint]) {
    if (!deps.isPresent()) return;
    await run(pass);
  }
}

/** What a failed re-check says: BullMQ keeps a job's error, and a port's message could name an order. */
class ReverifyIncompleteError extends Error {}

/**
 * One re-check job. A review that could not be re-checked fails the job, so BullMQ runs it again; the
 * ones already done are found unchanged.
 */
export async function runReverifyJob(deps: ProductReviewsMaintenanceJobDeps, request: ReverifyRequest): Promise<void> {
  if (!deps.isPresent()) return;
  let report: ReverifyReport;
  try {
    report = await enterSystemScope(PRODUCT_REVIEWS_REVERIFY_SCOPE_REASON, () => deps.reverification.onOrderEvent(request));
  } catch (error) {
    rethrowIfModuleDisabled(error);
    throw new ReverifyIncompleteError('product_reviews: the reviews of an order could not be read for a re-check');
  }
  if (report.skipped > 0) {
    throw new ReverifyIncompleteError(`product_reviews: ${report.skipped} of ${report.checked} purchases could not be re-checked`);
  }
}

export interface ReverifyProducer {
  /** Asks for a re-check. Answers whether a job was enqueued. */
  enqueue(request: ReverifyRequest): Promise<boolean>;
  close(): Promise<void>;
}

/** The producing side; the queue is built on first use, and without a connection nothing is enqueued. */
export function createReverifyProducer(redis: Redis | undefined): ReverifyProducer {
  let queue: Queue<ProductReviewsMaintenanceJobData> | undefined;
  return {
    async enqueue(request) {
      if (redis === undefined) return false;
      queue ??= createProductReviewsMaintenanceQueue(redis);
      await queue.add(
        PRODUCT_REVIEWS_REVERIFY_JOB,
        { trigger: request.trigger, orderId: request.orderId },
        { delay: REVERIFY_DELAY_MS, attempts: REVERIFY_ATTEMPTS, backoff: REVERIFY_BACKOFF },
      );
      return true;
    },
    async close() {
      await queue?.close();
      queue = undefined;
    },
  };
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
    // Two at a time: the daily tick may take minutes, and a re-check after an event must not wait for it.
    new Worker<ProductReviewsMaintenanceJobData>(
      PRODUCT_REVIEWS_MAINTENANCE_QUEUE,
      (job) =>
        job.name === PRODUCT_REVIEWS_REVERIFY_JOB
          ? runReverifyJob(input.deps, job.data as ReverifyRequest)
          : runProductReviewsMaintenanceJob(input.deps),
      { connection: moduleQueueRedis, concurrency: 2 },
    ),
  );
  await ensureProductReviewsMaintenanceSchedule(queue);
  return true;
}
