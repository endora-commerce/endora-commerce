import { Queue, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { ModuleDisabledError, enterSystemScope } from '@endora-commerce/platform/kernel';
import type { MemberRemovedDelivery, MemberRemovedJob } from '../services/member-removed-delivery.js';

/**
 * Issue #3115 — the e-mail to a removed member, served from a queue (Constitution X), so the
 * request that removes the member neither waits for the mail nor fails with it. Five attempts with
 * exponential backoff from 10 s.
 */
export const MEMBER_REMOVED_QUEUE = 'organizations.member_removed';

/**
 * An operator's choice in the dialog that removes the member ends the newsletter after the removal,
 * in a request of its own. The e-mail waits that long, so it does not say the newsletter goes on.
 */
const DELAY_MS = 60_000;

const SCOPE_REASON = 'organizations: read the account of a removed member and tell its owner';

export interface MemberRemovedProducer {
  /** Queue the e-mail of one removal. Answers whether a job was enqueued. */
  enqueue(job: MemberRemovedJob): Promise<boolean>;
  close(): Promise<void>;
}

/** The producing side; the queue is built on first use. A composition without queues enqueues nothing. */
export function createMemberRemovedProducer(redis: Redis | undefined): MemberRemovedProducer {
  let queue: Queue<MemberRemovedJob> | undefined;
  return {
    async enqueue({ customerAccountId, organizationId }) {
      if (redis === undefined) return false;
      queue ??= new Queue<MemberRemovedJob>(MEMBER_REMOVED_QUEUE, {
        connection: redis,
        defaultJobOptions: {
          delay: DELAY_MS,
          removeOnComplete: { age: 60 * 60, count: 100 },
          removeOnFail: { age: 24 * 60 * 60, count: 500 },
          attempts: 5,
          backoff: { type: 'exponential', delay: 10_000 },
        },
      });
      await queue.add('tell', { customerAccountId, organizationId });
      return true;
    },
    async close() {
      await queue?.close();
      queue = undefined;
    },
  };
}

/** What the consumer runs for one job. A switched-off module fails it for good; the retries take the rest. */
export function memberRemovedProcessor(
  delivery: Pick<MemberRemovedDelivery, 'deliver'>,
): (job: { readonly data: MemberRemovedJob }) => Promise<void> {
  return (job) =>
    enterSystemScope(SCOPE_REASON, async () => {
      try {
        await delivery.deliver(job.data);
      } catch (err) {
        if (err instanceof ModuleDisabledError) throw new UnrecoverableError(err.message);
        throw err;
      }
    });
}

/** Attach the consumer where this process runs one and has a connection. `attach` is `ctx.worker`. */
export function startMemberRemoved(input: {
  readonly process: (job: { readonly data: MemberRemovedJob }) => Promise<void>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<MemberRemovedJob>) => void;
}): void {
  if (!input.processRunsWorkers || input.moduleQueueRedis === undefined) return;
  input.attach(
    new Worker<MemberRemovedJob>(
      MEMBER_REMOVED_QUEUE,
      // The scope is entered at the site BullMQ invokes.
      (job) => enterSystemScope(SCOPE_REASON, () => input.process(job)),
      { connection: input.moduleQueueRedis, concurrency: 2 },
    ),
  );
}
