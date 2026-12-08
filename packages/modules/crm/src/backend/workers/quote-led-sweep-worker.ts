import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * Quote-led mode's sweep (`specs/203-quote-led-crm/` research R-03 §4, T026): a BullMQ job
 * scheduler every 60 s, consumed through `ctx.worker` so it stops with the module, in the
 * pattern of `event-reminder-worker.ts`. With CRM off nothing is read (FR-004). This tick runs
 * the retry branch; the reconcile and catch-up branches join it in T040.
 */
export const QUOTE_LED_SWEEP_QUEUE = 'crm-quote-led-sweep';
export const QUOTE_LED_SWEEP_SCHEDULER_ID = 'crm.quote_led.sweep';
export const QUOTE_LED_SWEEP_EVERY_MS = 60_000;
export const QUOTE_LED_SWEEP_SCOPE_REASON = 'crm: quote-led mode sweep';

export type QuoteLedSweepJobData = Record<string, never>;

export interface QuoteLedSweepTickDeps {
  /** The branches of one pass, in order. */
  readonly branches: ReadonlyArray<() => Promise<unknown>>;
  readonly isPresent: () => boolean;
  readonly log: PlatformLogger;
}

/**
 * One pass: presence first, then each branch. A branch that throws is logged in full and the
 * next one still runs; the next tick retries it.
 */
export function quoteLedSweepTick(deps: QuoteLedSweepTickDeps): () => Promise<void> {
  return async () => {
    if (!deps.isPresent()) return;
    for (const branch of deps.branches) {
      try {
        await branch();
      } catch (error) {
        rethrowIfModuleDisabled(error);
        deps.log.error({ err: error }, 'crm: a branch of the quote-led sweep failed; the next tick retries');
      }
    }
  };
}

/**
 * The consumer's job: presence, then whether a pass would do anything — asked without a scope, so
 * an idle tick writes no escape-hatch audit record — then the pass in the system scope. A failed
 * look counts as work: the pass decides.
 */
export async function runQuoteLedSweepJob(deps: {
  readonly tick: () => Promise<void>;
  readonly isPresent: () => boolean;
  readonly hasWork: () => Promise<boolean>;
}): Promise<void> {
  if (!deps.isPresent()) return;
  let hasWork = true;
  try {
    hasWork = await deps.hasWork();
  } catch (error) {
    rethrowIfModuleDisabled(error);
  }
  if (!hasWork) return;
  await enterSystemScope(QUOTE_LED_SWEEP_SCOPE_REASON, deps.tick);
}

export async function ensureQuoteLedSweepSchedule(
  queue: Pick<Queue<QuoteLedSweepJobData>, 'upsertJobScheduler'>,
): Promise<void> {
  await queue.upsertJobScheduler(
    QUOTE_LED_SWEEP_SCHEDULER_ID,
    { every: QUOTE_LED_SWEEP_EVERY_MS },
    { name: 'sweep', data: {} },
  );
}

export async function startQuoteLedSweep(input: {
  readonly tick: () => Promise<void>;
  readonly isPresent: () => boolean;
  readonly hasWork: () => Promise<boolean>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<QuoteLedSweepJobData>) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = new Queue<QuoteLedSweepJobData>(QUOTE_LED_SWEEP_QUEUE, {
    connection: moduleQueueRedis,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker<QuoteLedSweepJobData>(QUOTE_LED_SWEEP_QUEUE, () => runQuoteLedSweepJob(input), {
      connection: moduleQueueRedis,
      concurrency: 1,
    }),
  );
  await ensureQuoteLedSweepSchedule(queue);
  return true;
}
