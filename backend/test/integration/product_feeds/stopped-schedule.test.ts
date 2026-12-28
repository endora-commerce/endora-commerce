import { randomUUID } from 'node:crypto';
import { Queue, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FEED_GENERATION_QUEUE,
  createFeedGenerationWorker,
  type FeedGenerationJobData,
} from '../../../../packages/modules/product_feeds/src/backend/services/queues/feed-generation-queue.js';
import {
  BullFeedScheduler,
  feedSchedulerId,
} from '../../../../packages/modules/product_feeds/src/backend/services/queues/feed-scheduler.js';

import {
  TAXONOMY_REFRESH_QUEUE,
  createTaxonomyRefreshWorker,
  type TaxonomyRefreshJobData,
} from '../../../../packages/modules/product_feeds/src/backend/services/queues/taxonomy-refresh-queue.js';
import {
  TAXONOMY_REFRESH_SCHEDULER_ID,
  ensureTaxonomyRefreshSchedule,
} from '../../../../packages/modules/product_feeds/src/backend/workers/taxonomy-refresh-worker.js';

/**
 * Issue #3486 — a scheduler an older release left in Redis with a schedule
 * BullMQ 6 cannot read. Its job came due, was dropped without running and
 * returned to the queue for good.
 *
 * On a real Redis, because the loop is BullMQ's own; no backend server and no
 * database. A queue whose repeat strategy answers a time for any pattern stands
 * for the older release. The keys have a prefix of this file's own.
 */
const REPEATED = '0,0 3 * * *';

describe('product_feeds — a schedule BullMQ no longer reads [integration]', () => {
  const prefix = `pf-stopped-${randomUUID().slice(0, 8)}`;
  let redis: Redis;
  let queue: Queue<FeedGenerationJobData>;
  let checks: Queue<TaxonomyRefreshJobData>;
  const workers: Worker[] = [];

  const leaveBehind = async (queueName: string, id: string, data: object, dueInMs: number): Promise<void> => {
    const older = new Queue(queueName, {
      connection: redis,
      prefix,
      settings: { repeatStrategy: () => Date.now() + dueInMs },
    });
    await older.upsertJobScheduler(id, { pattern: REPEATED, tz: 'Europe/Warsaw' }, { name: 'job', data });
    await older.close();
  };
  const leaveFeedBehind = (productFeedId: string, dueInMs: number): Promise<void> =>
    leaveBehind(FEED_GENERATION_QUEUE, feedSchedulerId(productFeedId), { productFeedId, feedRunId: '' }, dueInMs);

  beforeAll(() => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    queue = new Queue(FEED_GENERATION_QUEUE, { connection: redis, prefix });
    checks = new Queue(TAXONOMY_REFRESH_QUEUE, { connection: redis, prefix });
  });

  afterAll(async () => {
    for (const worker of workers) await worker.close();
    for (const each of [queue, checks]) {
      await each.obliterate({ force: true });
      await each.close();
    }
    redis.disconnect();
  });

  it('leaves neither a scheduler nor a job once the start removes what no feed asks for', async () => {
    await leaveFeedBehind('later', 3_600_000);
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 1 });
    await new BullFeedScheduler(queue).reconcile([]);
    expect(await queue.getJobSchedulers()).toEqual([]);
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 0 });
  });

  it('runs a job that is already due once, and it does not return', async () => {
    await leaveFeedBehind('due', 0);
    const ran: string[] = [];
    const errors: string[] = [];
    const worker = createFeedGenerationWorker(redis, async (job) => void ran.push(job.data.productFeedId), { prefix });
    workers.push(worker);
    worker.on('error', (error) => errors.push(error.message));
    await expect.poll(() => queue.getJobCounts('completed'), { timeout: 10_000 }).toEqual({ completed: 1 });
    expect(ran).toEqual(['due']);
    expect(errors).toEqual([]);
    expect(await queue.getJobCounts('wait', 'active', 'delayed')).toEqual({ wait: 0, active: 0, delayed: 0 });
  });

  it('runs a due taxonomy check once, and the default schedule takes over', async () => {
    await leaveBehind(TAXONOMY_REFRESH_QUEUE, TAXONOMY_REFRESH_SCHEDULER_ID, {}, 0);
    let ran = 0;
    const errors: string[] = [];
    const worker = createTaxonomyRefreshWorker(redis, async () => void (ran += 1), { prefix });
    workers.push(worker);
    worker.on('error', (error) => errors.push(error.message));
    await expect.poll(() => checks.getJobCounts('completed'), { timeout: 10_000 }).toEqual({ completed: 1 });
    await ensureTaxonomyRefreshSchedule(checks);
    expect(ran).toBe(1);
    expect(errors).toEqual([]);
    expect((await checks.getJobSchedulers()).map((scheduler) => scheduler.pattern)).toEqual(['0 4 * * 1']);
    expect(await checks.getJobCounts('wait', 'active', 'delayed')).toEqual({ wait: 0, active: 0, delayed: 1 });
  });
});
