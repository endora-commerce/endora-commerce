import type { BackendServerHandle } from './test-server.js';

/**
 * The queue of the e-mail to a removed member as a test sees it (issue #3115): the shared test
 * server has no queue connection, so a file swaps the producer and drives the consumer's body
 * itself (`email-verification-jobs.ts` is the model).
 */
export interface CapturedMemberRemovedJob {
  readonly customerAccountId: string;
  readonly organizationId: string;
}

/** `setupBackendServer({ moduleOverrides })`'s entry; while `down.value` is true, enqueuing fails, and `'silent'` never answers. */
export function captureMemberRemovedJobs(
  into: CapturedMemberRemovedJob[],
  down: { value: boolean | 'silent' },
): Record<string, unknown> {
  return {
    organizationsMemberRemovedProducer: {
      enqueue: async (job: CapturedMemberRemovedJob) => {
        // What the platform's client does while Redis is away.
        if (down.value === 'silent') return new Promise<boolean>(() => {});
        if (down.value) throw new Error('queue unreachable');
        into.push(job);
        return true;
      },
      close: async () => undefined,
    },
  };
}

/** Run one job through the container's processor. */
export async function processMemberRemovedJob(h: BackendServerHandle, data: CapturedMemberRemovedJob): Promise<void> {
  await h.container.resolve<(job: { data: CapturedMemberRemovedJob }) => Promise<void>>(
    'organizationsMemberRemovedProcessor',
  )({ data });
}
