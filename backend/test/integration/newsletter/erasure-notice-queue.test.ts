import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ErasureNoticeNotSentError } from '../../../../packages/modules/newsletter/dist/backend/services/erasure-notice.service.js';
import {
  createErasureNoticeQueue,
  createErasureNoticeWorker,
  queueErasureNotice,
} from '../../../../packages/modules/newsletter/dist/backend/services/queues/newsletter-queues.js';

/**
 * Issue #3755 — the queue of erasure notices, on a real Redis: a failed attempt is tried again with the same
 * job, the last one is given up (which is when the address leaves the row and the delivery log), one the mail
 * server refused for good is not tried again, and the worker keeps to the send rate. What an attempt sends,
 * `consent-proof-erasure.test.ts` holds.
 */
describe('newsletter — the queue of erasure notices', () => {
  const prefix = `newsletter-erasure-notice-${randomUUID().slice(0, 8)}`;
  let redis: Redis;

  beforeAll(() => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
  });
  afterAll(async () => {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  /** A queue that tries twice, a few milliseconds apart: the attempts are what is under test, not the delay. */
  const quickQueue = (label: string) =>
    createErasureNoticeQueue(redis, {
      prefix: `${prefix}-${label}`,
      defaultJobOptions: { attempts: 2, backoff: { type: 'fixed', delay: 10 }, removeOnComplete: true, removeOnFail: true },
    });

  it('queues one job per notice, tried for about half an hour', async () => {
    const queue = createErasureNoticeQueue(redis, { prefix: `${prefix}-options` });
    try {
      const noticeId = randomUUID();
      await queueErasureNotice(queue, noticeId);
      await queueErasureNotice(queue, noticeId);
      const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
      expect(jobs.map((job) => job.id)).toEqual([`erasure-notice-${noticeId}`]);
      expect(jobs[0]!.opts).toMatchObject({ attempts: 8, backoff: { type: 'exponential', delay: 15_000 } });
    } finally {
      await queue.close();
    }
  });

  it('tries a notice again when the attempt fails, and gives nothing up when the next one succeeds', async () => {
    const queue = quickQueue('retry');
    const deliver = vi.fn().mockRejectedValueOnce(new ErasureNoticeNotSentError(new Error('mail server down'))).mockResolvedValue('sent');
    const giveUp = vi.fn().mockResolvedValue(undefined);
    const worker = createErasureNoticeWorker(redis, { deliver, giveUp }, 14, { prefix: `${prefix}-retry` });
    try {
      const noticeId = randomUUID();
      await queueErasureNotice(queue, noticeId);
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2), { timeout: 20_000 });
      await vi.waitFor(async () => expect(await queue.getJobCounts('waiting', 'delayed', 'active')).toEqual({ waiting: 0, delayed: 0, active: 0 }), { timeout: 20_000 });
      expect(deliver.mock.calls).toEqual([[noticeId], [noticeId]]);
      expect(giveUp).not.toHaveBeenCalled();
    } finally {
      await worker.close();
      await queue.close();
    }
  });

  it('gives a notice up after its last attempt, once', async () => {
    const queue = quickQueue('last');
    const deliver = vi.fn().mockRejectedValue(new ErasureNoticeNotSentError(new Error('mail server down')));
    const giveUp = vi.fn().mockResolvedValue(undefined);
    const worker = createErasureNoticeWorker(redis, { deliver, giveUp }, 14, { prefix: `${prefix}-last` });
    try {
      const noticeId = randomUUID();
      await queueErasureNotice(queue, noticeId);
      await vi.waitFor(() => expect(giveUp).toHaveBeenCalledTimes(1), { timeout: 20_000 });
      expect(deliver).toHaveBeenCalledTimes(2);
      expect(giveUp).toHaveBeenCalledWith(noticeId);
    } finally {
      await worker.close();
      await queue.close();
    }
  });

  it('does not try a notice again that the mail server refused for good, and gives it up', async () => {
    const queue = quickQueue('refused');
    const refusal = Object.assign(new Error('550 <someone@example.test> no such user'), { code: 'EENVELOPE', responseCode: 550 });
    const deliver = vi.fn().mockRejectedValue(new ErasureNoticeNotSentError(refusal));
    const giveUp = vi.fn().mockResolvedValue(undefined);
    const worker = createErasureNoticeWorker(redis, { deliver, giveUp }, 14, { prefix: `${prefix}-refused` });
    try {
      const noticeId = randomUUID();
      await queueErasureNotice(queue, noticeId);
      await vi.waitFor(() => expect(giveUp).toHaveBeenCalledTimes(1), { timeout: 20_000 });
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(giveUp).toHaveBeenCalledWith(noticeId);
    } finally {
      await worker.close();
      await queue.close();
    }
  });

  it('keeps to the send rate of the newsletter, at least one a second', async () => {
    const notices = { deliver: vi.fn(), giveUp: vi.fn() };
    const capped = createErasureNoticeWorker(redis, notices, 3, { prefix: `${prefix}-rate`, autorun: false });
    const floor = createErasureNoticeWorker(redis, notices, 0, { prefix: `${prefix}-rate`, autorun: false });
    try {
      expect(capped.opts.limiter).toEqual({ max: 3, duration: 1_000 });
      expect(floor.opts.limiter).toEqual({ max: 1, duration: 1_000 });
    } finally {
      await capped.close();
      await floor.close();
    }
  });
});
