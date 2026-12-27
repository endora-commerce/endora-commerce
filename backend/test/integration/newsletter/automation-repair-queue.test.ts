import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createAutomationResumeQueue,
  createAutomationResumeWorker,
  createAutomationStepQueue,
  requeueAutomationStep,
  scheduleAutomationRepair,
} from '../../../../packages/modules/newsletter/dist/backend/services/queues/newsletter-queues.js';

/**
 * Issue #3185 — the queue side of the repair, on a real Redis: the worker looks
 * for lost steps on a schedule, resumes the one automation an *Activate* names,
 * and never piles up jobs for a step that already has a repair's job. What a
 * lost step is, `automation.test.ts` holds.
 */
describe('newsletter — the repair of automation steps on its queue', () => {
  const prefix = `newsletter-repair-${randomUUID().slice(0, 8)}`;
  let redis: Redis;

  beforeAll(() => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
  });
  afterAll(async () => {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  it('looks for lost steps on its schedule, installed once, and resumes the automation a job names', async () => {
    const queue = createAutomationResumeQueue(redis, { prefix });
    const automations = { resumeRuns: vi.fn(async () => undefined), requeueLostSteps: vi.fn(async () => 0) };
    await scheduleAutomationRepair(queue);
    await scheduleAutomationRepair(queue);
    expect(await queue.getJobSchedulers()).toHaveLength(1);

    const worker = createAutomationResumeWorker(redis, automations, { prefix });
    try {
      await vi.waitFor(() => expect(automations.requeueLostSteps).toHaveBeenCalledTimes(1), { timeout: 20_000 });
      expect(automations.resumeRuns).not.toHaveBeenCalled();
      await queue.add('resume', { automationId: 'one' });
      await vi.waitFor(() => expect(automations.resumeRuns).toHaveBeenCalledWith('one'), { timeout: 20_000 });
    } finally {
      await worker.close();
      await queue.close();
    }
  });

  it('keeps one job for a step however often it is found, and takes the step again once that job is gone', async () => {
    const queue = createAutomationStepQueue(redis, { prefix });
    const runId = randomUUID();
    try {
      await requeueAutomationStep(queue, runId, 2);
      await requeueAutomationStep(queue, runId, 2);
      await requeueAutomationStep(queue, runId, 3);
      const jobs = await queue.getJobs(['waiting']);
      expect(jobs.map((job) => job.data.stepIndex).sort()).toEqual([2, 3]);
      await jobs.find((job) => job.data.stepIndex === 2)!.remove();
      await requeueAutomationStep(queue, runId, 2);
      expect(await queue.getWaitingCount()).toBe(2);
    } finally {
      await queue.close();
    }
  });
});
