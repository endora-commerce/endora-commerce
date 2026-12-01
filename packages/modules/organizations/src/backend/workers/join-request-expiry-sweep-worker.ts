import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { JOIN_REQUEST_EXPIRY_SCOPE_REASON, type JoinRequestService } from '../services/join-request-service.js';

/**
 * The join-request expiry sweep (`specs/191-membership-join-requests/` research
 * R-18, FR-038): a BullMQ Job Scheduler every 15 minutes and its consumer,
 * attached through `ctx.worker` (Principle X), modelled on `related_payers`'
 * `request-expiry-sweep-worker.ts`. An `exists` probe with no scope, then one
 * batch of 200 under `enterSystemScope`, one `organization.join_request.expire`
 * Command per row; a lost race is skipped.
 */
export const JOIN_REQUEST_EXPIRY_SWEEP_QUEUE = 'organizations.join_request_expiry.sweep';
export const JOIN_REQUEST_EXPIRY_SWEEP_SCHEDULER_ID = 'organizations.join_request_expiry.sweep';
export const JOIN_REQUEST_EXPIRY_SWEEP_EVERY_MS = 15 * 60 * 1000;

export type JoinRequestExpirySweepJobData = Record<string, never>;

export interface JoinRequestExpirySweepDeps {
  readonly expiry: Pick<JoinRequestService, 'hasExpirable' | 'sweepInScope'>;
  readonly isPresent: () => boolean;
  readonly log: PlatformLogger;
}

/** One tick: nothing when the module is off or nothing is due. */
export async function runJoinRequestExpirySweepTick(deps: JoinRequestExpirySweepDeps): Promise<void> {
  if (!deps.isPresent()) return;
  if (!(await deps.expiry.hasExpirable())) return;
  await enterSystemScope(JOIN_REQUEST_EXPIRY_SCOPE_REASON, async () => {
    try {
      const result = await deps.expiry.sweepInScope();
      if (result.expiredCount > 0 || result.skippedCount > 0) {
        deps.log.info({ ...result }, 'organizations: join-request expiry sweep finished');
      }
    } catch (error) {
      rethrowIfModuleDisabled(error);
      deps.log.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'organizations: the join-request expiry sweep failed; the next tick retries',
      );
    }
  });
}

/** Builds the queue, the consumer and the schedule where this process consumes queues; `false` elsewhere. */
export async function startJoinRequestExpirySweep(
  input: JoinRequestExpirySweepDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker<JoinRequestExpirySweepJobData>) => void;
    readonly onClose: (close: () => Promise<void>) => void;
  },
): Promise<boolean> {
  if (!input.processRunsWorkers || input.moduleQueueRedis === undefined) return false;
  const redis: Redis = input.moduleQueueRedis;
  const queue = new Queue<JoinRequestExpirySweepJobData>(JOIN_REQUEST_EXPIRY_SWEEP_QUEUE, {
    connection: redis,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker<JoinRequestExpirySweepJobData>(JOIN_REQUEST_EXPIRY_SWEEP_QUEUE, () => runJoinRequestExpirySweepTick(input), {
      connection: redis,
      concurrency: 1,
    }),
  );
  await queue.upsertJobScheduler(JOIN_REQUEST_EXPIRY_SWEEP_SCHEDULER_ID, { every: JOIN_REQUEST_EXPIRY_SWEEP_EVERY_MS }, { name: 'sweep', data: {} });
  return true;
}
