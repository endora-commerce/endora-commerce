import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { OPPORTUNITY_TEXT_ERASURE_REASON, type OpportunityTextErasureService } from '../services/opportunity-text-erasure-service.js';

/**
 * The daily clock of the removal of texts after an anonymisation (issue #3914): what the
 * event did not reach. As with the stall job, BullMQ holds the schedule and nothing else — what
 * is due is read from the tables on every tick — the consumer goes through `ctx.worker`, so no
 * tick runs while the module is off, and the scope is entered only when something is left to ask
 * about.
 */
export const OPPORTUNITY_TEXT_ERASURE_QUEUE = 'crm-opportunity-text-erasure';
export const OPPORTUNITY_TEXT_ERASURE_EVERY_MS = 24 * 60 * 60 * 1000;

export type OpportunityTextErasureJobData = Record<string, never>;

export interface OpportunityTextErasureTickDeps {
  readonly erasure: Pick<OpportunityTextErasureService, 'hasWork' | 'reconcile'>;
  readonly log: PlatformLogger;
}

/** One tick. A failed pass is logged, not re-thrown: the next tick reads the same rows again. */
export async function runOpportunityTextErasureTick(deps: OpportunityTextErasureTickDeps): Promise<void> {
  try {
    if (!(await deps.erasure.hasWork())) return;
    await enterSystemScope(OPPORTUNITY_TEXT_ERASURE_REASON, () => deps.erasure.reconcile());
  } catch (error) {
    rethrowIfModuleDisabled(error);
    deps.log.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'crm: removing the texts of anonymised customers failed; the next tick retries',
    );
  }
}

/** Build the consumer and install the schedule, where the host says this process runs one. */
export async function startOpportunityTextErasure(
  input: OpportunityTextErasureTickDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker<OpportunityTextErasureJobData>) => void;
    readonly onClose: (close: () => Promise<void>) => void;
  },
): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis: connection } = input;
  if (!processRunsWorkers || connection === undefined) return false;
  const queue = new Queue<OpportunityTextErasureJobData>(OPPORTUNITY_TEXT_ERASURE_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker<OpportunityTextErasureJobData>(OPPORTUNITY_TEXT_ERASURE_QUEUE, () => runOpportunityTextErasureTick(input), {
      connection,
      concurrency: 1,
    }),
  );
  await queue.upsertJobScheduler(OPPORTUNITY_TEXT_ERASURE_QUEUE, { every: OPPORTUNITY_TEXT_ERASURE_EVERY_MS }, { name: 'sweep', data: {} });
  return true;
}
