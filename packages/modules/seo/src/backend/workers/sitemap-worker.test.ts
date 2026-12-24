import { describe, expect, it, vi } from 'vitest';
import {
  SITEMAP_JOB_OPTIONS,
  SITEMAP_WORKER_CONCURRENCY,
  createSitemapQueue,
  createSitemapWake,
  runSitemapJob,
  startSitemapWorker,
} from './sitemap-worker.js';

const bull = vi.hoisted(() => ({
  queues: [] as Array<{ name: string; options: Record<string, unknown>; upsertJobScheduler: ReturnType<typeof vi.fn>; add: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>,
  workers: [] as Array<{ name: string; options: Record<string, unknown> }>,
}));
vi.mock('bullmq', () => ({
  Queue: class {
    upsertJobScheduler = vi.fn(async () => undefined);
    add = vi.fn(async () => undefined);
    close = vi.fn(async () => undefined);
    constructor(readonly name: string, readonly options: Record<string, unknown>) {
      bull.queues.push(this as never);
    }
  },
  Worker: class {
    constructor(readonly name: string, _processor: unknown, readonly options: Record<string, unknown>) {
      bull.workers.push(this as never);
    }
  },
}));

const FREED = { removeOnComplete: true, removeOnFail: true, attempts: 3, backoff: { type: 'exponential', delay: 2_000 } };
const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

/** `specs/217-sitemap-index/` T021. */
describe('the sitemap worker', () => {
  it('wakes at most once a second, with an id that is free again whatever becomes of the job', async () => {
    let now = 0;
    const add = vi.fn(async () => undefined);
    const wake = createSitemapWake({ add, log: log(), now: () => now });
    for (let i = 0; i < 50; i += 1) wake();
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith('wake', {}, { ...FREED, jobId: 'seo.sitemap.wake', delay: 2_000 });
    now = 1_000;
    wake();
    expect(add).toHaveBeenCalledTimes(2);
  });

  it('logs a wake it could not add, and never throws', async () => {
    const logger = log();
    createSitemapWake({ add: async () => Promise.reject(new Error('redis is away')), log: logger })();
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(1));
  });

  it.each(['tick', 'wake'])('a %s adds one job per due channel and works on none itself', async (name) => {
    const add = vi.fn(async () => undefined);
    const enterScope = vi.fn();
    const work = { dueChannels: async () => ['a', 'b'], runChannel: vi.fn(), requestMissing: vi.fn(async () => undefined) };
    const boot = { asked: false };
    await runSitemapJob({ name, data: {} }, { work, add, enterScope, boot });
    expect(add.mock.calls).toEqual(['a', 'b'].map((id) => ['channel', { channelId: id }, { ...FREED, jobId: `seo.sitemap.channel.${id}` }]));
    expect(work.runChannel).not.toHaveBeenCalled();
    expect(enterScope).not.toHaveBeenCalled();
    // What was never built is asked for once per process, on its first tick.
    await runSitemapJob({ name, data: {} }, { work, add, enterScope, boot });
    expect(work.requestMissing).toHaveBeenCalledTimes(1);
  });

  it('enters the system scope once for a channel with work, and never for one without', async () => {
    const enterScope = vi.fn(async (_reason: string, run: () => Promise<unknown>) => run()) as never;
    const work = { dueChannels: async () => ['a'], runChannel: vi.fn(async () => 'built' as const), requestMissing: vi.fn() };
    const deps = { boot: { asked: false }, work, add: vi.fn(async () => undefined), enterScope };
    await runSitemapJob({ name: 'channel', data: { channelId: 'gone-quiet' } }, deps);
    expect(enterScope).not.toHaveBeenCalled();
    await runSitemapJob({ name: 'channel', data: { channelId: 'a' } }, deps);
    expect(enterScope).toHaveBeenCalledTimes(1);
    expect(work.runChannel).toHaveBeenCalledWith('a');
  });

  it('starts only in a worker process, and says when nobody here builds', async () => {
    const work = { dueChannels: vi.fn(), runChannel: vi.fn(), requestMissing: vi.fn() };
    const attach = vi.fn();
    const redis = {} as never;
    const start = (runWorkers: boolean, logger = log()) =>
      startSitemapWorker({ runWorkers, redis, queue: createSitemapQueue(redis), work, log: logger, attach });
    const logger = log();
    expect(await start(false, logger)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ sitemapNoWorker: true }), expect.any(String));
    expect(bull.workers).toEqual([]);
    bull.queues.length = 0;

    expect(await start(true)).toBe(true);
    expect(await start(true)).toBe(true); // every boot upserts the same scheduler
    expect(attach).toHaveBeenCalledTimes(2);
    expect(bull.workers[0]).toMatchObject({ name: 'seo.sitemap', options: { concurrency: SITEMAP_WORKER_CONCURRENCY } });
    expect(SITEMAP_WORKER_CONCURRENCY).toBe(4);
    for (const queue of bull.queues) {
      expect(queue.options['defaultJobOptions']).toEqual(FREED);
      expect(queue.upsertJobScheduler).toHaveBeenCalledWith('seo.sitemap.tick', { every: 10_000 }, { name: 'tick', data: {}, opts: SITEMAP_JOB_OPTIONS });
    }
    expect(SITEMAP_JOB_OPTIONS).toEqual(FREED);
  });
});
