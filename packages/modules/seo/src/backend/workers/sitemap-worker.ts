import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SitemapWork } from '../services/sitemap-work.js';

/**
 * The clock of the sitemap builder (`specs/217-sitemap-index/research.md` R-3; Principle X), on the
 * shape of `search`'s index sync worker.
 *
 * **BullMQ is the clock and nothing more.** A tick every ten seconds, and a wake after a request,
 * read which channels are due and add one job per channel; the channel job does the work, so a
 * ten-minute build of one channel keeps none of the others waiting. No job carries state: what is
 * asked for is a row, so a lost job loses a tick and never a request. Every job is removed when it
 * ends, however it ends — a fixed id BullMQ still remembers would swallow the next request.
 */
export const SITEMAP_QUEUE = 'seo.sitemap';
export const SITEMAP_TICK_SCHEDULER_ID = 'seo.sitemap.tick';
export const SITEMAP_TICK_EVERY_MS = 10_000;
export const SITEMAP_WAKE_JOB_ID = 'seo.sitemap.wake';
export const SITEMAP_WAKE_DELAY_MS = 2_000;
export const SITEMAP_WAKE_THROTTLE_MS = 1_000;
export const SITEMAP_CHANNEL_JOB_PREFIX = 'seo.sitemap.channel.';
export const SITEMAP_WORKER_CONCURRENCY = 4;

export const SITEMAP_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: true,
  attempts: 3,
  backoff: { type: 'exponential', delay: 2_000 },
} as const;

export interface SitemapJobData {
  readonly channelId?: string;
}

type AddJob = (name: string, data: SitemapJobData, options: Record<string, unknown>) => Promise<unknown>;

export function createSitemapQueue(redis: Redis, prefix?: string): Queue<SitemapJobData> {
  return new Queue<SitemapJobData>(SITEMAP_QUEUE, {
    connection: redis,
    ...(prefix !== undefined ? { prefix } : {}),
    defaultJobOptions: SITEMAP_JOB_OPTIONS,
  });
}

/** At most one wake a second per process, and never a rejection: the tick is the backstop. */
export function createSitemapWake(input: { readonly add: AddJob; readonly log: Pick<PlatformLogger, 'warn'>; readonly now?: () => number }): () => void {
  const now = input.now ?? Date.now;
  let lastAt = Number.NEGATIVE_INFINITY;
  return () => {
    const at = now();
    if (at - lastAt < SITEMAP_WAKE_THROTTLE_MS) return;
    lastAt = at;
    void input.add('wake', {}, { ...SITEMAP_JOB_OPTIONS, jobId: SITEMAP_WAKE_JOB_ID, delay: SITEMAP_WAKE_DELAY_MS }).catch((err: unknown) => {
      input.log.warn({ module: 'seo', queue: SITEMAP_QUEUE, err }, 'seo: the sitemap builder could not be woken; the next tick runs it');
    });
  };
}

export interface SitemapJobDeps {
  readonly work: Pick<SitemapWork, 'dueChannels' | 'runChannel' | 'requestMissing'>;
  readonly add: AddJob;
  /** Whether this process still has to ask for the sitemaps that were never built. */
  readonly boot: { asked: boolean };
  /** Opens the system scope; called only for a channel that has work. */
  readonly enterScope: <T>(reason: string, run: () => Promise<T>) => Promise<T>;
}

export async function runSitemapJob(job: { readonly name: string; readonly data: SitemapJobData }, deps: SitemapJobDeps): Promise<void> {
  const { channelId } = job.data;
  // On the first tick rather than in a boot hook: a job is held while `seo` is off, a hook is not.
  if (channelId === undefined && !deps.boot.asked) {
    await deps.work.requestMissing();
    deps.boot.asked = true;
  }
  const due = await deps.work.dueChannels();
  if (channelId !== undefined) {
    if (due.includes(channelId)) await deps.enterScope('seo.sitemap', () => deps.work.runChannel(channelId));
    return;
  }
  for (const id of due) await deps.add('channel', { channelId: id }, { ...SITEMAP_JOB_OPTIONS, jobId: `${SITEMAP_CHANNEL_JOB_PREFIX}${id}` });
}

/**
 * Start the consumer where this process runs workers. `attach` is `ctx.worker`, so the work gate
 * holds a job while `seo` is off.
 */
export async function startSitemapWorker(input: {
  readonly runWorkers: boolean;
  readonly redis: Redis;
  readonly queue: Queue<SitemapJobData>;
  readonly work: SitemapJobDeps['work'];
  readonly log: PlatformLogger;
  readonly attach: (worker: Worker<SitemapJobData>) => void;
  readonly queuePrefix?: string;
}): Promise<boolean> {
  const { redis, queue, work, queuePrefix: prefix } = input;
  if (!input.runWorkers) {
    input.log.warn(
      { module: 'seo', queue: SITEMAP_QUEUE, sitemapNoWorker: true },
      'seo: sitemaps are built by a worker and this process runs none; a process in the worker role must run, or no sitemap is ever built',
    );
    return false;
  }
  const deps: Omit<SitemapJobDeps, 'enterScope'> = {
    work,
    add: (name, data, options) => queue.add(name, data, options),
    boot: { asked: false },
  };
  input.attach(
    new Worker<SitemapJobData>(SITEMAP_QUEUE, (job: Job<SitemapJobData>) => runSitemapJob(job, { ...deps, enterScope: (reason, run) => enterSystemScope(reason, run) }), {
      connection: redis,
      concurrency: SITEMAP_WORKER_CONCURRENCY,
      ...(prefix !== undefined ? { prefix } : {}),
    }),
  );
  await queue.upsertJobScheduler(SITEMAP_TICK_SCHEDULER_ID, { every: SITEMAP_TICK_EVERY_MS }, { name: 'tick', data: {}, opts: SITEMAP_JOB_OPTIONS });
  return true;
}
