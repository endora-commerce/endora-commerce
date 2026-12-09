import type { BackendServerHandle } from './test-server.js';

/**
 * The self-service password-reset request queue as a test sees it (issue
 * #1422). The shared test server has no queue connection, so a file swaps the
 * producer for one that keeps what the route asked to enqueue, and drives the
 * processor — the consumer's body, in the system scope — itself.
 */
export interface CapturedPasswordResetJob {
  readonly normalizedEmail: string;
  readonly salesChannelId: string | null;
  readonly language: string | null;
  readonly origin: string;
}

/** `setupBackendServer({ moduleOverrides })`'s entry: a producer that records each job in `into`. */
export function capturePasswordResetJobs(into: CapturedPasswordResetJob[]): Record<string, unknown> {
  return {
    organizationsPasswordResetProducer: {
      enqueue: async (job: CapturedPasswordResetJob) => {
        into.push(job);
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
