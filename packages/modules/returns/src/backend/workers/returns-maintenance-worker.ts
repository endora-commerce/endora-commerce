import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type ErasurePassHandle } from '@endora-commerce/platform/kernel';

/**
 * The `returns-maintenance` clock (`specs/180-off-platform-complaints/` research R-15,
 * Constitution X; `forms`' `forms-maintenance-worker.ts` is the model): once a day it
 * deletes the pending uploads nobody filed, and runs the erasure passes over the cases of
 * anonymised accounts. `specs/181-guest-complaints/` (research R-9) adds two steps:
 * erasing the personal data of guest cases closed longer ago than the retention period,
 * then deleting guest verification rows older than 7 days (FR-026). Presence first —
 * a step that falls due while the module is off runs at the first tick after it is back —
 * each pass inside the system scope with its own reason, a failed pass logged and retried
 * on the next tick.
 */

export const RETURNS_MAINTENANCE_QUEUE = 'returns-maintenance';
export const RETURNS_MAINTENANCE_SCHEDULER_ID = RETURNS_MAINTENANCE_QUEUE;
export const RETURNS_MAINTENANCE_EVERY_MS = 24 * 60 * 60_000;

export const RETURNS_UPLOAD_SWEEP_SCOPE_REASON = 'returns: delete the pending uploads nobody filed';
export const RETURNS_ERASURE_SCOPE_REASON = 'returns: erase the cases of anonymised customer accounts';
export const RETURNS_REFUND_REASONS_SCOPE_REASON = 'returns: clear the reasons stated about the refunds of erased cases';

export type ReturnsMaintenanceJobData = Record<string, never>;

export interface ReturnsMaintenancePass {
  readonly scopeReason: string;
  hasWork(now: Date): Promise<boolean>;
  run(now: Date): Promise<unknown>;
}

export interface ReturnsMaintenanceJobDeps {
  readonly isPresent: () => boolean;
  readonly uploads: ReturnsMaintenancePass;
  /** `ctx.erasurePass`' handles, for anonymised accounts. The platform runs them while `returns` is off. */
  readonly erasures: ReadonlyArray<Pick<ErasurePassHandle, 'runOnce'>>;
  /** 181 — `return_case.guest_data.erase` (trigger `retention`) for every due guest case. */
  readonly guestRetention: ReturnsMaintenancePass;
  /** 181 FR-026 — verification rows older than 7 days. */
  readonly guestVerifications: ReturnsMaintenancePass;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/** The passes of a tick in order: each asks whether it has work, then runs in a system scope of its own. */
export async function runReturnsPasses(
  deps: Pick<ReturnsMaintenanceJobDeps, 'isPresent' | 'log'>,
  passes: ReadonlyArray<ReturnsMaintenancePass | Pick<ErasurePassHandle, 'runOnce'>>,
  now: Date,
): Promise<void> {
  for (const pass of passes) {
    if (!deps.isPresent()) return;
    if ('runOnce' in pass) {
      // It asks for work, takes its lock, enters its scope and logs what fails.
      await pass.runOnce(now);
      continue;
    }
    let hasWork = true;
    try {
      hasWork = await pass.hasWork(now);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      hasWork = true;
    }
    if (!hasWork) continue;
    try {
      await enterSystemScope(pass.scopeReason, () => pass.run(now));
    } catch (error) {
      rethrowIfModuleDisabled(error);
      deps.log.warn(
        { pass: pass.scopeReason, error: error instanceof Error ? error.message : String(error) },
        'returns: a maintenance pass failed; the next tick retries',
      );
    }
  }
}

function maintenancePasses(deps: ReturnsMaintenanceJobDeps): ReadonlyArray<ReturnsMaintenancePass | Pick<ErasurePassHandle, 'runOnce'>> {
  return [deps.uploads, ...deps.erasures, deps.guestRetention, deps.guestVerifications];
}

export function runReturnsMaintenanceJob(deps: ReturnsMaintenanceJobDeps, now: Date = new Date()): Promise<void> {
  return runReturnsPasses(deps, maintenancePasses(deps), now);
}

/** What a repeatable queue of this module is started with. */
export interface ReturnsClockInput {
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<ReturnsMaintenanceJobData>) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}

export function startReturnsMaintenance(input: ReturnsClockInput & { readonly deps: ReturnsMaintenanceJobDeps }): Promise<boolean> {
  return startReturnsClock(input, {
    queue: RETURNS_MAINTENANCE_QUEUE,
    everyMs: RETURNS_MAINTENANCE_EVERY_MS,
    job: input.deps,
    passes: maintenancePasses(input.deps),
  });
}

/** One queue, one worker, one schedule of the queue's own name. */
export async function startReturnsClock(
  input: ReturnsClockInput,
  clock: {
    readonly queue: string;
    readonly everyMs: number;
    readonly job: Pick<ReturnsMaintenanceJobDeps, 'isPresent' | 'log'>;
    readonly passes: ReadonlyArray<ReturnsMaintenancePass | Pick<ErasurePassHandle, 'runOnce'>>;
  },
): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = new Queue<ReturnsMaintenanceJobData>(clock.queue, {
    connection: moduleQueueRedis,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 }, attempts: 3 },
  });
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    new Worker<ReturnsMaintenanceJobData>(clock.queue, () => runReturnsPasses(clock.job, clock.passes, new Date()), {
      connection: moduleQueueRedis,
      concurrency: 1,
    }),
  );
  await queue.upsertJobScheduler(clock.queue, { every: clock.everyMs }, { name: 'sweep', data: {} });
  return true;
}
