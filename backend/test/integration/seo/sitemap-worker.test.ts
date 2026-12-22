import { randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRedisSitemapLeaseStore } from '../../../../packages/modules/seo/src/backend/services/sitemap-lease.js';
import { createSitemapQueue, createSitemapWake, startSitemapWorker } from '../../../../packages/modules/seo/src/backend/workers/sitemap-worker.js';

/** `specs/217-sitemap-index/` T021 — the lease and the worker on a real Redis and BullMQ. */
describe('the sitemap worker on Redis (217)', () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
  let redis: Redis;
  let prefix: string;
  const closers: Array<() => Promise<unknown>> = [];

  beforeEach(() => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    prefix = `t217-${randomUUID()}`;
  });
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  it('leases a channel to one holder, and only that holder extends or releases it', async () => {
    const lease = createRedisSitemapLeaseStore(redis, `${prefix}:`);
    expect(await lease.acquire('c', 'one')).toBe(true);
    expect(await lease.acquire('c', 'two')).toBe(false);
    expect(await lease.acquire('other', 'two')).toBe(true);
    await redis.pexpire(`${prefix}:c`, 1_000);
    expect(await lease.extend('c', 'two')).toBe(false);
    expect(await lease.extend('c', 'one')).toBe(true);
    expect(await redis.pttl(`${prefix}:c`)).toBeGreaterThan(50_000);
    await lease.release('c', 'two');
    expect(await lease.acquire('c', 'two')).toBe(false);
    await lease.release('c', 'one');
    expect(await lease.extend('c', 'one')).toBe(false);
    expect(await lease.acquire('c', 'two')).toBe(true);
  });

  it('works a channel again after its job completed, and after one failed', async () => {
    const due = new Set(['a']);
    const outcomes: Array<'ok' | 'throw'> = ['ok', 'throw', 'throw', 'throw', 'ok'];
    const runs: string[] = [];
    const work = {
      dueChannels: async () => [...due],
      requestMissing: vi.fn(async () => undefined),
      runChannel: async (id: string) => {
        const outcome = outcomes.shift() ?? 'ok';
        runs.push(outcome);
        if (outcome === 'throw') throw new Error('database is away');
        due.delete(id);
        return 'built' as const;
      },
    };
    const queue = createSitemapQueue(redis, prefix);
    closers.push(() => queue.close());
    const start = startSitemapWorker({ runWorkers: true, redis, queue, queuePrefix: prefix, work, log, attach: (worker: Worker) => closers.push(() => worker.close()) });
    expect(await start).toBe(true);
    await vi.waitFor(() => expect(runs).toEqual(['ok']), { timeout: 15_000 });
    expect(work.requestMissing).toHaveBeenCalledTimes(1);

    // A second request, by a wake; every attempt of its job fails, and the channel is still worked later.
    due.add('a');
    createSitemapWake({ add: (name, data, options) => queue.add(name, data, options), log })();
    await vi.waitFor(() => expect(runs).toEqual(['ok', 'throw', 'throw', 'throw', 'ok']), { timeout: 45_000 });
    expect(await queue.getFailed()).toEqual([]);
    expect(work.requestMissing).toHaveBeenCalledTimes(1);
  }, 70_000);
});
