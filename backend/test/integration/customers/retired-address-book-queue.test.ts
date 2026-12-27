import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RETIRED_ADDRESS_BOOK_QUEUE,
  removeRetiredAddressBookQueue,
} from '../../../../packages/modules/customers/src/backend/workers/retired-address-book-queue.js';

/**
 * `specs/173-b2c-address-book-merge/` release 2 — what a release-1 process left
 * in Redis under `customers.address-book-retirement` is removed on boot, on a
 * real Redis.
 *
 * Release 1 enqueued one job under a fixed id at every worker boot, retried a
 * failed run with a backoff (a delayed job), and a process that died mid-run
 * left an active one. Release 2 has no consumer for the queue, so each of
 * those would stay for good. The removal takes the queue whole — waiting,
 * delayed and active jobs, and any repeat a deployment may have added — and a
 * boot with nothing left finds nothing to do.
 *
 * The queue lives under a key prefix of this run's own, because the Redis is
 * shared with every other run on the machine.
 */
describe('customers — the retired address-book queue is removed on boot (spec 173 release 2)', () => {
  let redis: Redis;
  const prefix = `customers-retired-queue-test-${randomUUID().slice(0, 8)}`;
  const log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never;

  const keys = () => redis.keys(`${prefix}:${RETIRED_ADDRESS_BOOK_QUEUE}:*`);

  beforeAll(() => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
  });

  afterAll(async () => {
    const left = await redis.keys(`${prefix}:*`);
    if (left.length > 0) await redis.del(...left);
    await redis.quit();
  });

  it('removes a waiting job, a delayed retry and a repeat release 1 left behind', async () => {
    const queue = new Queue(RETIRED_ADDRESS_BOOK_QUEUE, { connection: redis, prefix });
    await queue.add('retire', {}, { jobId: 'customers.address-book-retirement', attempts: 5 });
    await queue.add('retire', {}, { jobId: 'retry', delay: 60_000 });
    await queue.upsertJobScheduler('leftover-repeat', { every: 60_000 }, { name: 'retire', data: {} });
    expect(Object.values(await queue.getJobCounts()).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(2);
    expect(await keys()).not.toEqual([]);
    await queue.close();

    expect(
      await removeRetiredAddressBookQueue({ processRunsWorkers: true, moduleQueueRedis: redis, log, queuePrefix: prefix }),
    ).toBe(true);

    expect(await keys()).toEqual([]);
    // A reading handle writes no `meta` hash of its own, so the next case sees
    // only what the removal left.
    const reopened = new Queue(RETIRED_ADDRESS_BOOK_QUEUE, { connection: redis, prefix, skipMetasUpdate: true });
    expect(Object.values(await reopened.getJobCounts()).every((count) => count === 0)).toBe(true);
    expect(await reopened.getJobSchedulers()).toEqual([]);
    await reopened.close();
  });

  it('a later boot, with nothing left, finds nothing and does not fail', async () => {
    expect(await keys()).toEqual([]);
    expect(
      await removeRetiredAddressBookQueue({ processRunsWorkers: true, moduleQueueRedis: redis, log, queuePrefix: prefix }),
    ).toBe(true);
    expect(await keys()).toEqual([]);
  });

  it('leaves the shared connection open for the queues that still use it', async () => {
    await removeRetiredAddressBookQueue({ processRunsWorkers: true, moduleQueueRedis: redis, log, queuePrefix: prefix });
    expect(await redis.ping()).toBe('PONG');
  });
});
