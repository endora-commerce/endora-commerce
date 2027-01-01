import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { OrderProjectLinkService } from '../services/order-project-link-service.js';

/**
 * The clock of the order join (`specs/223-project-value-and-parties/` research
 * R-3, contracts/ports-and-events.md §4; Constitution X). The deadline-alert
 * worker is the model (`stage-alert-worker.ts`).
 *
 * **BullMQ is the clock and nothing more.** One Job Scheduler fires every 20
 * seconds and its job carries no data: the waiting orders are rows in
 * PostgreSQL, so a flushed or unanswering Redis loses ticks and never an
 * order. Two processes ticking at once are safe: every settling and every
 * put-off of a row is conditional on what the pass read.
 */

export const ORDER_JOIN_QUEUE = 'projects-order-join';
export const ORDER_JOIN_SCHEDULER_ID = 'projects-order-join';
/** Every twenty seconds: an order joins within about that of its placement. */
export const ORDER_JOIN_EVERY_MS = 20_000;

export type OrderJoinJobData = Record<string, never>;

export const ORDER_JOIN_SCOPE_REASON = 'projects: join placed orders to the projects of their quotes';

export interface OrderJoinJobDeps {
  readonly joins: Pick<OrderProjectLinkService, 'hasWork' | 'pass'>;
  /** Whether this module is present — the platform's one answer, on both axes. */
  readonly isPresent: () => boolean;
  readonly log: Pick<PlatformLogger, 'info' | 'error'>;
  /** The clock; a test moves it. */
  readonly now?: () => Date;
}

/**
 * One tick. **Presence first**: a module that is off asks its tables nothing.
 * Then the probe, outside any scope — an idle tick opens no system scope and
 * writes no escape-hatch record; a probe that cannot answer counts as yes.
 * A failed pass is logged with its error and not re-thrown: the next tick is
 * the retry, and each row carries its own.
 */
export async function runOrderJoinJob(deps: OrderJoinJobDeps): Promise<void> {
  if (!deps.isPresent()) return;
  const now = deps.now?.() ?? new Date();
  let hasWork = true;
  try {
    hasWork = await deps.joins.hasWork(now);
  } catch (error) {
    rethrowIfModuleDisabled(error);
  }
  if (!hasWork) return;
  const started = Date.now();
  try {
    // No request behind a tick, and the pass is platform-wide by design.
    const summary = await enterSystemScope(ORDER_JOIN_SCOPE_REASON, () => deps.joins.pass(now));
    deps.log.info({ ...summary, durationMs: Date.now() - started }, 'projects: an order-join pass ran');
  } catch (error) {
    rethrowIfModuleDisabled(error);
    deps.log.error({ err: error }, 'projects: an order-join pass failed; the next tick retries');
  }
}

export function createOrderJoinQueue(redis: Redis): Queue<OrderJoinJobData> {
  return new Queue<OrderJoinJobData>(ORDER_JOIN_QUEUE, {
    connection: redis,
    // A tick is worth nothing once it has run.
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
}

/** Install the module-wide schedule. Idempotent by scheduler id. */
export async function ensureOrderJoinSchedule(
  queue: Pick<Queue<OrderJoinJobData>, 'upsertJobScheduler'>,
): Promise<void> {
  await queue.upsertJobScheduler(ORDER_JOIN_SCHEDULER_ID, { every: ORDER_JOIN_EVERY_MS }, { name: 'join', data: {} });
}

/**
 * Build and start the consumer where the host says this process runs one and
 * offers a connection. `attach` is `ctx.worker`, which stops it with the
 * module; `onClose` closes the queue. Answers whether a consumer was started.
 */
export async function startOrderJoins(
  input: OrderJoinJobDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker<OrderJoinJobData>) => void;
    readonly onClose: (close: () => Promise<void>) => void;
  },
): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = createOrderJoinQueue(moduleQueueRedis);
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker<OrderJoinJobData>(ORDER_JOIN_QUEUE, () => runOrderJoinJob(input), {
      connection: moduleQueueRedis,
      concurrency: 1,
    }),
  );
  await ensureOrderJoinSchedule(queue);
  return true;
}
