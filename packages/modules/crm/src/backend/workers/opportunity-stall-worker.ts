import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  enterSystemScope,
  rethrowIfModuleDisabled,
  type PlatformLogger,
} from '@endora-commerce/platform/kernel';
import { STALL_CHECK_EVERY_MS, type OpportunityStallService } from '../services/opportunity-stall-service.js';

/**
 * The clock of the stall job (`specs/224-crm-stalled-opportunities/` FR-020,
 * `contracts/stall-detection.md` §2; Constitution X) — the event reminder worker's shape.
 *
 * **BullMQ is the clock and nothing more.** One module-wide Job Scheduler fires every fifteen
 * minutes and its job carries no data: what has stalled is read from the opportunities, their
 * statuses and their history on every tick, so a flushed Redis loses a tick and never a stall,
 * and a move, a threshold change or a reassignment has no queue to keep in step. Fifteen minutes
 * is ample precision against thresholds counted in days.
 *
 * **More than one consumer is fine.** A fact is unique on its stay and is claimed `for update skip
 * locked` before it is delivered, so two worker processes ticking at once split the rows rather
 * than telling anybody twice.
 *
 * A queue of its own rather than a second job kind on `crm-event-reminders`: a different cadence,
 * and one queue would couple the two.
 */

export { STALL_CHECK_EVERY_MS };

export const OPPORTUNITY_STALL_QUEUE = 'crm-opportunity-stalls';
export const OPPORTUNITY_STALL_SCHEDULER_ID = 'crm-opportunity-stalls';

export type OpportunityStallJobData = Record<string, never>;

export const OPPORTUNITY_STALL_SCOPE_REASON = 'crm: record and announce stalled opportunities';

export interface OpportunityStallTickDeps {
  readonly stalls: Pick<OpportunityStallService, 'sweep'>;
  /** Whether this module is present — the platform's one answer, on both axes. */
  readonly isPresent: () => boolean;
  readonly log: PlatformLogger;
}

/**
 * The body of one tick: one pass of the sweep.
 *
 * **Presence is decided first, outside the `try`** (Constitution XVII). The consumer stops with
 * the module because it is attached through the platform's worker seam; this is the same question
 * asked once more for the tick already in hand when the module was switched off — a module that is
 * off records and tells nothing.
 *
 * A failed pass is logged and **not** re-thrown: the next tick is the retry, and whatever this pass
 * had claimed and not delivered it gave back before it stopped. A module switched off underneath a
 * delivery is the exception and is never swallowed.
 */
export function opportunityStallTick(deps: OpportunityStallTickDeps): () => Promise<void> {
  return async () => {
    if (!deps.isPresent()) return;
    try {
      await deps.stalls.sweep();
    } catch (error) {
      rethrowIfModuleDisabled(error);
      deps.log.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'crm: a pass over the stalled opportunities failed; the next tick retries',
      );
    }
  };
}

export interface OpportunityStallJobDeps {
  /** One pass, run inside the system scope — {@link opportunityStallTick}. */
  readonly tick: () => Promise<void>;
  /** Whether this module is present — asked before anything is read. */
  readonly isPresent: () => boolean;
  /** Whether a pass would do anything: yes or no, and nothing else. */
  readonly hasWork: () => Promise<boolean>;
}

/**
 * What BullMQ invokes for one job: ask whether a pass has anything to do, and open the system
 * scope only when it has (issue #120) — so a tick with nothing to record writes no
 * `tenant.escape_hatch` record. **Presence first**; the question is asked outside any scope and
 * answers yes or no (`OpportunityStallService.hasStallWork`); **a question that cannot be answered
 * counts as yes**, and a module switched off is never absorbed.
 */
export async function runOpportunityStallJob(deps: OpportunityStallJobDeps): Promise<void> {
  if (!deps.isPresent()) return;
  let hasWork = true;
  try {
    hasWork = await deps.hasWork();
  } catch (error) {
    rethrowIfModuleDisabled(error);
    hasWork = true;
  }
  if (!hasWork) return;
  // There is no request behind a tick, and the pass is platform-wide by design.
  await enterSystemScope(OPPORTUNITY_STALL_SCOPE_REASON, deps.tick);
}

export function createOpportunityStallQueue(redis: Redis): Queue<OpportunityStallJobData> {
  return new Queue<OpportunityStallJobData>(OPPORTUNITY_STALL_QUEUE, {
    connection: redis,
    // A tick is worth nothing once it has run: a short tail for whoever looks at the queue.
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
}

/** Install the module-wide schedule. Idempotent by scheduler id, so it is safe on every boot. */
export async function ensureOpportunityStallSchedule(
  queue: Pick<Queue<OpportunityStallJobData>, 'upsertJobScheduler'>,
): Promise<void> {
  await queue.upsertJobScheduler(
    OPPORTUNITY_STALL_SCHEDULER_ID,
    { every: STALL_CHECK_EVERY_MS },
    { name: 'sweep', data: {} },
  );
}

/**
 * Build and start the consumer — where the host says this process runs one
 * (`processRunsWorkers`) **and** offers a connection to build it on (`moduleQueueRedis`). The
 * shared test server says neither and its tests drive the sweep directly. `attach` is the
 * platform's worker seam (`ctx.worker`); `onClose` registers the queue's own shutdown. Answers
 * whether a consumer was started.
 */
export async function startOpportunityStalls(
  input: OpportunityStallJobDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker<OpportunityStallJobData>) => void;
    readonly onClose: (close: () => Promise<void>) => void;
  },
): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = createOpportunityStallQueue(moduleQueueRedis);
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    // One tick at a time per process: a second concurrent pass would only skip the rows the first holds.
    new Worker<OpportunityStallJobData>(OPPORTUNITY_STALL_QUEUE, () => runOpportunityStallJob(input), {
      connection: moduleQueueRedis,
      concurrency: 1,
    }),
  );
  await ensureOpportunityStallSchedule(queue);
  return true;
}
