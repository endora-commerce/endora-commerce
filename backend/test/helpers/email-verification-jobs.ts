import type { BackendServerHandle } from './test-server.js';

/**
 * The verification e-mails' queue as a test sees it (issue #3174). The shared
 * test server has no queue connection, so a file swaps the producer for one
 * that keeps what was asked for, and drives the processor — the consumer's
 * body, in the system scope — itself (`password-reset-jobs.ts` is the model).
 */
export interface CapturedEmailVerificationJob {
  readonly customerAccountId: string;
  readonly salesChannelId: string | null;
  readonly language: string | null;
}

/** `setupBackendServer({ moduleOverrides })`'s entry: records each job in `into`; while `down.value` is true, enqueuing fails. */
export function captureEmailVerificationJobs(
  into: CapturedEmailVerificationJob[],
  down: { value: boolean } = { value: false },
): Record<string, unknown> {
  return {
    organizationsEmailVerificationProducer: {
      enqueue: async (job: CapturedEmailVerificationJob) => {
        if (down.value) throw new Error('queue unreachable');
        into.push(job);
        return true;
      },
      close: async () => undefined,
    },
  };
}

/** Run one job through the container's processor; answers what it recorded as the job's progress. */
export async function processEmailVerificationJob(
  h: BackendServerHandle,
  job: CapturedEmailVerificationJob,
  progress: unknown = undefined,
): Promise<object[]> {
  const processor = h.container.resolve<(job: unknown) => Promise<void>>('organizationsEmailVerificationProcessor');
  const recorded: object[] = [];
  await processor({
    data: job,
    progress,
    updateProgress: async (p: object) => {
      recorded.push(p);
    },
  });
  return recorded;
}
