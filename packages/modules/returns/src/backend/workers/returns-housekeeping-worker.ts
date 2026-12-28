import {
  runReturnsPasses,
  startReturnsClock,
  type ReturnsClockInput,
  type ReturnsMaintenanceJobDeps,
  type ReturnsMaintenancePass,
} from './returns-maintenance-worker.js';

/**
 * The `returns-housekeeping` clock (issue #905): the passes that cannot wait for
 * the daily `returns-maintenance` one. Hourly, because a refund falls due at the
 * end of a day in the shop's zone. Each pass runs as the daily ones do.
 */
export const RETURNS_HOUSEKEEPING_QUEUE = 'returns-housekeeping';
export const RETURNS_HOUSEKEEPING_EVERY_MS = 60 * 60_000;

export interface ReturnsHousekeepingJobDeps extends Pick<ReturnsMaintenanceJobDeps, 'isPresent' | 'log'> {
  readonly passes: readonly ReturnsMaintenancePass[];
}

export function runReturnsHousekeepingJob(deps: ReturnsHousekeepingJobDeps, now: Date = new Date()): Promise<void> {
  return runReturnsPasses(deps, deps.passes, now);
}

export function startReturnsHousekeeping(input: ReturnsClockInput & { readonly deps: ReturnsHousekeepingJobDeps }): Promise<boolean> {
  return startReturnsClock(input, {
    queue: RETURNS_HOUSEKEEPING_QUEUE,
    everyMs: RETURNS_HOUSEKEEPING_EVERY_MS,
    run: () => runReturnsHousekeepingJob(input.deps),
  });
}
