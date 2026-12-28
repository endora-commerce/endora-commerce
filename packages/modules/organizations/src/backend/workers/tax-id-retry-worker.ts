import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { TAX_ID_RETRY_SWEEP_EVERY_MS } from '../registry-lookup/retry-schedule.js';
import type { TaxIdRetryService } from '../services/tax-id-retry-service.js';

/**
 * Issue #1878 — the clock of the automatic tax-ID lookups: a BullMQ Job
 * Scheduler and its consumer, attached through `ctx.worker` (Principle X), as
 * `join-request-expiry-sweep-worker.ts` has them. Concurrency 1: the registries
 * are asked one call at a time.
 */
export const TAX_ID_RETRY_QUEUE = 'organizations.tax_id_retry.sweep';
export const TAX_ID_RETRY_SCHEDULER_ID = 'organizations.tax_id_retry.sweep';
export const TAX_ID_RETRY_SCOPE_REASON = 'organizations: repeat the tax-ID lookups a registry did not answer';

export type TaxIdRetryJobData = Record<string, never>;

export interface TaxIdRetryWorkerDeps {
  readonly retries: Pick<TaxIdRetryService, 'hasDue' | 'runDue'>;
  readonly isPresent: () => boolean;
  readonly log: PlatformLogger;
}

/** One tick: nothing when the module is off or nothing is due. */
export async function runTaxIdRetryTick(deps: TaxIdRetryWorkerDeps): Promise<void> {
  if (!deps.isPresent()) return;
  await enterSystemScope(TAX_ID_RETRY_SCOPE_REASON, async () => {
    try {
      if (!(await deps.retries.hasDue())) return;
      const run = await deps.retries.runDue();
      deps.log.info({ ...run }, 'organizations: automatic tax-ID lookups finished');
    } catch (error) {
      rethrowIfModuleDisabled(error);
      deps.log.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'organizations: the automatic tax-ID lookups failed; the next tick retries',
      );
    }
  });
}

/** Builds the queue, the consumer and the schedule where this process consumes queues; `false` elsewhere. */
export async function startTaxIdRetries(
  input: TaxIdRetryWorkerDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker<TaxIdRetryJobData>) => void;
    readonly onClose: (close: () => Promise<void>) => void;
  },
): Promise<boolean> {
  if (!input.processRunsWorkers || input.moduleQueueRedis === undefined) return false;
  const redis: Redis = input.moduleQueueRedis;
  const queue = new Queue<TaxIdRetryJobData>(TAX_ID_RETRY_QUEUE, {
    connection: redis,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(new Worker<TaxIdRetryJobData>(TAX_ID_RETRY_QUEUE, () => runTaxIdRetryTick(input), { connection: redis, concurrency: 1 }));
  await queue.upsertJobScheduler(TAX_ID_RETRY_SCHEDULER_ID, { every: TAX_ID_RETRY_SWEEP_EVERY_MS }, { name: 'sweep', data: {} });
  return true;
}
