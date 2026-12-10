import type { BackendServerHandle } from './test-server.js';

/**
 * The self-service password-reset request queue as a test sees it (issue
 * #1422). The shared test server has no queue connection, so a file swaps the
 * producer for one that keeps what the route asked to enqueue, and drives the
 * processor — the consumer's body, in the system scope — itself.
 *
 * Owner ruling of 2026-12-09 — a request the throttle refuses queues a
 * `throttled` job (at most one per address per delay), and the consumer writes
 * the `customer_account.authentication_throttled` audit entry when an account
 * has the address. Those jobs are captured apart from the request jobs.
 */
export interface CapturedPasswordResetJob {
  readonly normalizedEmail: string;
  readonly salesChannelId: string | null;
  readonly language: string | null;
  readonly origin: string;
}

/** The `throttled` job a refused request queues. */
export interface CapturedThrottledResetJob {
  readonly normalizedEmail: string;
  readonly retryAfterSeconds: number;
}

/**
 * `setupBackendServer({ moduleOverrides })`'s entry: a producer that records
 * each request job in `into` and each `throttled` job in `throttled`. An
 * address in `failThrottledOnce` has its next `throttled` enqueue fail (and is
 * dropped from the set), as an unreachable queue would.
 */
export function capturePasswordResetJobs(
  into: CapturedPasswordResetJob[],
  throttled: CapturedThrottledResetJob[] = [],
  failThrottledOnce: Set<string> = new Set(),
): Record<string, unknown> {
  return {
    organizationsPasswordResetProducer: {
      enqueue: async (job: CapturedPasswordResetJob) => {
        into.push(job);
        return true;
      },
      enqueueThrottled: async (job: CapturedThrottledResetJob) => {
        if (failThrottledOnce.delete(job.normalizedEmail)) throw new Error('queue unreachable');
        throttled.push(job);
        return true;
      },
      close: async () => undefined,
    },
  };
}

export interface ProcessedPasswordResetJob {
  readonly outcome: unknown;
  /** What the run recorded as the job's progress, in order. */
  readonly progress: object[];
}

/** Run one job through the container's processor, as the consumer would, with `progress` as an earlier attempt left it. */
export async function processPasswordResetJob(
  h: BackendServerHandle,
  job: CapturedPasswordResetJob,
  progress: unknown = undefined,
): Promise<ProcessedPasswordResetJob> {
  const processor = h.container.resolve<(job: unknown) => Promise<unknown>>('organizationsPasswordResetProcessor');
  const recorded: object[] = [];
  const outcome = await processor({
    name: 'request',
    data: job,
    progress,
    updateProgress: async (p: object) => {
      recorded.push(p);
    },
  });
  return { outcome, progress: recorded };
}

/** Run one `throttled` job through the container's processor, as the consumer would. */
export async function processThrottledResetJob(
  h: BackendServerHandle,
  job: CapturedThrottledResetJob,
): Promise<unknown> {
  const processor = h.container.resolve<(job: unknown) => Promise<unknown>>('organizationsPasswordResetProcessor');
  return processor({
    name: 'throttled',
    data: job,
    progress: undefined,
    updateProgress: async () => undefined,
  });
}

/** Run every captured job for `email` (folded) once, in order, and drop them from `jobs`. */
export async function processPasswordResetJobsFor(
  h: BackendServerHandle,
  jobs: CapturedPasswordResetJob[],
  email: string,
): Promise<void> {
  const folded = email.trim().toLowerCase();
  const mine = jobs.filter((job) => job.normalizedEmail === folded);
  for (const job of mine) {
    jobs.splice(jobs.indexOf(job), 1);
    await processPasswordResetJob(h, job);
  }
}
