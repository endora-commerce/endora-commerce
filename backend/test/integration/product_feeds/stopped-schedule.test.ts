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
  let worker: Worker<FeedGenerationJobData> | undefined;

  const leaveBehind = async (productFeedId: string, dueInMs: number): Promise<void> => {
    const older = new Queue<FeedGenerationJobData>(FEED_GENERATION_QUEUE, {
      connection: redis,
      prefix,
      settings: { repeatStrategy: () => Date.now() + dueInMs },
    });
    await older.upsertJobScheduler(
      feedSchedulerId(productFeedId),
      { pattern: REPEATED, tz: 'Europe/Warsaw' },
      { name: 'generate', data: { productFeedId, feedRunId: '' } },
    );
    await older.close();
  };

  beforeAll(() => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    queue = new Queue(FEED_GENERATION_QUEUE, { connection: redis, prefix });
  });

  afterAll(async () => {
    await worker?.close();
    await queue.obliterate({ force: true });
    await queue.close();
    redis.disconnect();
  });

  it('leaves neither a scheduler nor a job once the start removes what no feed asks for', async () => {
    await leaveBehind('later', 3_600_000);
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 1 });
    await new BullFeedScheduler(queue).reconcile([]);
    expect(await queue.getJobSchedulers()).toEqual([]);
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 0 });
  });

  it('runs a job that is already due once, and it does not return', async () => {
    await leaveBehind('due', 0);
    const ran: string[] = [];
    const errors: string[] = [];
    worker = createFeedGenerationWorker(redis, async (job) => void ran.push(job.data.productFeedId), { prefix });
    worker.on('error', (error) => errors.push(error.message));
    await expect.poll(() => queue.getJobCounts('completed'), { timeout: 10_000 }).toEqual({ completed: 1 });
    expect(ran).toEqual(['due']);
    expect(errors).toEqual([]);
    expect(await queue.getJobCounts('wait', 'active', 'delayed')).toEqual({ wait: 0, active: 0, delayed: 0 });
  });
});
