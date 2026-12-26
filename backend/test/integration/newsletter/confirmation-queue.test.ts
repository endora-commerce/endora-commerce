import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfirmationEmailNotSentError } from '../../../../packages/modules/newsletter/dist/backend/services/confirmation-email.js';
import {
  createConfirmationQueue,
  createConfirmationWorker,
} from '../../../../packages/modules/newsletter/dist/backend/services/queues/newsletter-queues.js';

/**
 * Issue #3155 — the confirmation e-mail's queue, on a real Redis: a failed
 * attempt is tried again with the same job, and one whose e-mail went out says
 * so to the next. What an attempt sends, `subscribe.test.ts` holds.
 */
describe('newsletter — the queue of confirmation e-mails', () => {
  const prefix = `newsletter-confirmation-${randomUUID().slice(0, 8)}`;
  const data = { subscriberId: randomUUID(), signupId: randomUUID(), salesChannelId: randomUUID(), language: 'pl-PL', expiresAt: 4_000_000_000 };
  let redis: Redis;

  beforeAll(() => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
  });
  afterAll(async () => {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  it('tries again when the mail server does not take the e-mail, and knows when it has', async () => {
    const queue = createConfirmationQueue(redis, { prefix });
    const deliver = vi
      .fn<Parameters<typeof createConfirmationWorker>[1]['deliver']>()
      .mockRejectedValueOnce(new Error('mail server down'))
      // Taken by the mail server, and the attempt fails afterwards.
      .mockImplementationOnce(async (_job, attempt) => {
        await attempt.recordSent();
        throw new Error('the worker stopped');
      })
      .mockResolvedValue(undefined);
    const worker = createConfirmationWorker(redis, { deliver }, { prefix });
    try {
      const job = await queue.add('send', data);
      expect(job.opts).toMatchObject({ attempts: 8, backoff: { type: 'exponential', delay: 15_000 } });
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        await vi.waitFor(async () => expect(await job.isDelayed()).toBe(true), { timeout: 20_000 });
        await job.promote();
        await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(attempt + 1), { timeout: 20_000 });
      }
      await vi.waitFor(async () => expect(await job.isCompleted()).toBe(true), { timeout: 20_000 });
      expect(deliver.mock.calls.map(([sent]) => sent)).toEqual([data, data, data]);
      expect(deliver.mock.calls.map(([, attempt]) => attempt.alreadySent)).toEqual([false, false, true]);
    } finally {
      await worker.close();
      await queue.close();
    }
  });

  it('does not try an e-mail again that the mail server refused for good', async () => {
    const queue = createConfirmationQueue(redis, { prefix: `${prefix}-refused` });
    const refusal = Object.assign(new Error('550 <someone@example.test> no such user'), { code: 'EENVELOPE', responseCode: 550 });
    const deliver = vi.fn().mockRejectedValue(new ConfirmationEmailNotSentError(refusal));
    const worker = createConfirmationWorker(redis, { deliver }, { prefix: `${prefix}-refused` });
    try {
      const { id } = await queue.add('send', data);
      await vi.waitFor(async () => expect(await queue.getFailedCount()).toBe(1), { timeout: 20_000 });
      expect(deliver).toHaveBeenCalledTimes(1);
      const kept = (await queue.getJob(id!))!;
      expect(kept.failedReason).toBe('the confirmation e-mail was not sent: Error, code EENVELOPE, SMTP status 550');
      expect(JSON.stringify(kept)).not.toContain('someone@example.test');
    } finally {
      await worker.close();
      await queue.close();
    }
  });
});
