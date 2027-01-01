import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/**
 * The `product-reviews-requests` clock (`specs/215-product-reviews/` research R-14, Constitution X): a
 * tick every fifteen minutes, without data. What is due is read from `product_review_requests`, so a
 * flushed Redis delays an e-mail and never loses or repeats one, and the claim of each row lets two
 * worker processes tick at once.
 */

export const PRODUCT_REVIEWS_REQUESTS_QUEUE = 'product-reviews-requests';
export const PRODUCT_REVIEWS_REQUESTS_SCHEDULER_ID = PRODUCT_REVIEWS_REQUESTS_QUEUE;
export const PRODUCT_REVIEWS_REQUESTS_EVERY_MS = 15 * 60_000;

export const PRODUCT_REVIEWS_REQUESTS_SCOPE_REASON =
  'product_reviews: send the review requests customers agreed to receive';

type TickData = Record<string, never>;

export interface ProductReviewRequestsJobDeps {
  /** Whether this module is present — the platform's one answer, on both axes. */
  readonly isPresent: () => boolean;
  /** Whether a request is due — yes or no, asked outside any scope. */
  readonly hasWork: (now: Date) => Promise<boolean>;
  readonly sweep: (now: Date) => Promise<unknown>;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/**
 * One tick: presence first, outside any `try`; then the probe; and only for due requests the system
 * scope, whose entry writes an audit row. A sweep that fails as a whole is logged, and the next tick is
 * the retry.
 */
export async function runProductReviewRequestsJob(deps: ProductReviewRequestsJobDeps, now: Date = new Date()): Promise<void> {
  if (!deps.isPresent()) return;
  try {
    if (!(await deps.hasWork(now))) return;
    await enterSystemScope(PRODUCT_REVIEWS_REQUESTS_SCOPE_REASON, () => deps.sweep(now));
  } catch (error) {
    rethrowIfModuleDisabled(error);
    deps.log.warn(
      { error: error instanceof Error ? error.name : 'unknown' },
      'product_reviews: a sweep of the review requests failed; the next one retries',
    );
  }
}

/** As `startProductReviewsMaintenance`: a consumer only where the host runs workers and offers a connection. */
export async function startProductReviewRequests(input: {
  readonly deps: ProductReviewRequestsJobDeps;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<TickData>) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = new Queue<TickData>(PRODUCT_REVIEWS_REQUESTS_QUEUE, {
    connection: moduleQueueRedis,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker<TickData>(PRODUCT_REVIEWS_REQUESTS_QUEUE, () => runProductReviewRequestsJob(input.deps), {
      connection: moduleQueueRedis,
      concurrency: 1,
    }),
  );
  await queue.upsertJobScheduler(
    PRODUCT_REVIEWS_REQUESTS_SCHEDULER_ID,
    { every: PRODUCT_REVIEWS_REQUESTS_EVERY_MS },
    { name: 'tick', data: {} },
  );
  return true;
}
