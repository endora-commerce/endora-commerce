import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * The queue of the release-1 job that retired the personal address book
 * (`specs/173-b2c-address-book-merge/` plan R-1). Release 2 dropped the table
 * and the job with it, so nothing consumes this queue any more.
 */
export const RETIRED_ADDRESS_BOOK_QUEUE = 'customers.address-book-retirement';

/**
 * Removes what a release-1 process left under {@link RETIRED_ADDRESS_BOOK_QUEUE}
 * — the job it enqueued at boot under a fixed id, a retry delayed by its
 * backoff, a job that was active when the process stopped — so none of it sits
 * in Redis for good. `obliterate({ force: true })` takes the queue whole,
 * active jobs and any repeat included; on a queue that holds nothing it does
 * nothing, so every boot may run it.
 *
 * Run where the host says this process consumes queues and offers a
 * connection, as the module's other queues are built. A failure is logged at
 * `warn` and does not stop the boot: the leftover keys are inert, since no
 * consumer exists, and the next boot tries again. The queue is closed either
 * way; the shared connection stays open for the queues that still use it.
 * Answers whether the queue was removed.
 *
 * It can go once every instance has booted a release that runs it.
 */
export async function removeRetiredAddressBookQueue(input: {
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly log: PlatformLogger;
  readonly queuePrefix?: string;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis, queuePrefix } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = new Queue(RETIRED_ADDRESS_BOOK_QUEUE, {
    connection: moduleQueueRedis,
    // BullMQ writes the queue's `meta` hash from the constructor, unawaited; one
    // landing after `obliterate` would leave the key behind, so write none.
    skipMetasUpdate: true,
    ...(queuePrefix !== undefined ? { prefix: queuePrefix } : {}),
  });
  try {
    // command-coverage-ignore: Redis-only. The queue of a job release 2 removed;
    // no database row is written, and nothing about a record changes.
    await queue.obliterate({ force: true });
    return true;
  } catch (error) {
    input.log.warn(
      { err: error },
      `customers: could not remove the retired queue ${RETIRED_ADDRESS_BOOK_QUEUE}; the next boot tries again`,
    );
    return false;
  } finally {
    await queue.close();
  }
}
