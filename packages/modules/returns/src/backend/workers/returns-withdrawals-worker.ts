import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { runReturnsPasses, type ReturnsMaintenanceJobDeps, type ReturnsMaintenancePass } from './returns-maintenance-worker.js';

/**
 * The `returns-withdrawals` clock (issue #905, design §7, Constitution X): what a consumer's
 * withdrawal needs within hours rather than days, so not the daily `returns-maintenance` tick.
 * Its passes run as that clock's do ({@link runReturnsPasses}): presence first, the probe outside
 * any scope, each pass in the system scope with its own reason, a failure logged and retried by
 * the next tick: the acknowledgements that did not go out, and the account numbers no refund needs.
 */

export const RETURNS_WITHDRAWALS_QUEUE = 'returns-withdrawals';
export const RETURNS_WITHDRAWALS_SCHEDULER_ID = RETURNS_WITHDRAWALS_QUEUE;
export const RETURNS_WITHDRAWALS_EVERY_MS = 60 * 60_000;

export const RETURNS_ACKNOWLEDGEMENT_SCOPE_REASON = 'returns: send again the acknowledgements of withdrawals that did not go out';
export const RETURNS_REFUND_ACCOUNT_SCOPE_REASON = 'returns: clear the account numbers no refund needs any more';

export type ReturnsWithdrawalsJobData = Record<string, never>;

export interface ReturnsWithdrawalsJobDeps extends Pick<ReturnsMaintenanceJobDeps, 'isPresent' | 'log'> {
  readonly passes: readonly ReturnsMaintenancePass[];
}

export function runReturnsWithdrawalsJob(deps: ReturnsWithdrawalsJobDeps, now: Date = new Date()): Promise<void> {
  return runReturnsPasses(deps, deps.passes, now, (pass) => enterSystemScope(pass.scopeReason, () => pass.run(now)));
}

export async function startReturnsWithdrawals(input: {
  readonly deps: ReturnsWithdrawalsJobDeps;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<ReturnsWithdrawalsJobData>) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = new Queue<ReturnsWithdrawalsJobData>(RETURNS_WITHDRAWALS_QUEUE, {
    connection: moduleQueueRedis,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 }, attempts: 3 },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker<ReturnsWithdrawalsJobData>(RETURNS_WITHDRAWALS_QUEUE, () => runReturnsWithdrawalsJob(input.deps), {
      connection: moduleQueueRedis,
      concurrency: 1,
    }),
  );
  await queue.upsertJobScheduler(
    RETURNS_WITHDRAWALS_SCHEDULER_ID,
    { every: RETURNS_WITHDRAWALS_EVERY_MS },
    { name: 'sweep', data: {} },
  );
  return true;
}
