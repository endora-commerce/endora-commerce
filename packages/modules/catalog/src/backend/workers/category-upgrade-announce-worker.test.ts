import { describe, expect, it, vi } from 'vitest';
import {
  CATEGORY_UPGRADE_ANNOUNCE_JOB_ID,
  CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS,
  CATEGORY_UPGRADE_ANNOUNCE_LEASE_MARGIN_MS,
  enqueueCategoryUpgradeAnnounce,
  enqueueCategoryUpgradeAnnounceOnBoot,
  runCategoryUpgradeAnnounceJob,
  startCategoryUpgradeAnnounce,
} from './category-upgrade-announce-worker.js';
import {
  revalidateCategories,
  withCategoryRevalidationBatch,
  withDeferredCategoryRevalidation,
} from '../services/category-revalidation-batch.js';

/**
 * Feature 214 (T068, the half that needs no database; research R-22) — the boot hook only
 * enqueues, once, with a fixed job id and options that let a failed job be replaced; the consumer
 * exists only where the process runs workers; a failed job is logged with what is left and
 * rethrown so BullMQ retries; `catalog:categories` is posted once per batch. The claim / emit /
 * confirm cycle against Postgres is `backend/test/integration/catalog/category-upgrade-announce.test.ts`.
 */

describe('enqueueCategoryUpgradeAnnounce — boot only enqueues', () => {
  it('adds one job with the fixed id, attempts, exponential backoff and removal on completion and failure', async () => {
    const add = vi.fn(async () => undefined);
    expect(await enqueueCategoryUpgradeAnnounce({ hasUnannounced: async () => true, queue: { add } })).toBe(true);
    expect(add).toHaveBeenCalledOnce();
    expect(add).toHaveBeenCalledWith('announce', {}, CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS);
    expect(CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS).toEqual({
      jobId: CATEGORY_UPGRADE_ANNOUNCE_JOB_ID,
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it('two compositions booting together ask for the same job id, which BullMQ adds once', async () => {
    const ids = new Set<string>();
    const queue = { add: vi.fn(async (_name: string, _data: object, options: { jobId: string }) => void ids.add(options.jobId)) };
    await Promise.all([
      enqueueCategoryUpgradeAnnounce({ hasUnannounced: async () => true, queue }),
      enqueueCategoryUpgradeAnnounce({ hasUnannounced: async () => true, queue }),
    ]);
    expect([...ids]).toEqual([CATEGORY_UPGRADE_ANNOUNCE_JOB_ID]);
  });

  it('with nothing unannounced: the one question, nothing enqueued', async () => {
    const add = vi.fn();
    const hasUnannounced = vi.fn(async () => false);
    expect(await enqueueCategoryUpgradeAnnounce({ hasUnannounced, queue: { add } })).toBe(false);
    expect(hasUnannounced).toHaveBeenCalledOnce();
    expect(add).not.toHaveBeenCalled();
  });
});

describe('enqueueCategoryUpgradeAnnounceOnBoot — the boot hook (commit 7388c6e5d5, review of PR #2719)', () => {
  const queue = () => ({ add: vi.fn(async () => undefined), close: vi.fn(async () => undefined) });

  it('asks nothing where the composition registers no queue connection at all, or registers none set', async () => {
    for (const cradle of [{}, { moduleQueueRedis: undefined }]) {
      const hasUnannounced = vi.fn(async () => true);
      const openQueue = vi.fn(queue);
      expect(await enqueueCategoryUpgradeAnnounceOnBoot({ cradle, hasUnannounced, openQueue, log: { error: vi.fn() } })).toBe(false);
      expect(hasUnannounced).not.toHaveBeenCalled();
      expect(openQueue).not.toHaveBeenCalled();
    }
  });

  it('with a connection: asks once, opens the queue only for a yes, adds the one job and closes the queue', async () => {
    const opened = queue();
    const openQueue = vi.fn(() => opened);
    expect(
      await enqueueCategoryUpgradeAnnounceOnBoot({ cradle: { moduleQueueRedis: {} }, hasUnannounced: async () => true, openQueue, log: { error: vi.fn() } }),
    ).toBe(true);
    expect(opened.add).toHaveBeenCalledWith('announce', {}, CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS);
    expect(opened.close).toHaveBeenCalledOnce();
    const none = vi.fn(queue);
    await enqueueCategoryUpgradeAnnounceOnBoot({ cradle: { moduleQueueRedis: {} }, hasUnannounced: async () => false, openQueue: none, log: { error: vi.fn() } });
    expect(none).not.toHaveBeenCalled();
  });

  it('a failure is logged and never thrown: boot does not wait on Redis', async () => {
    const error = vi.fn();
    const opened = { add: vi.fn(async () => Promise.reject(new Error('redis down'))), close: vi.fn(async () => undefined) };
    await expect(
      enqueueCategoryUpgradeAnnounceOnBoot({ cradle: { moduleQueueRedis: {} }, hasUnannounced: async () => true, openQueue: () => opened, log: { error } }),
    ).resolves.toBe(false);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ error: 'redis down' }), expect.stringContaining('next boot'));
    expect(opened.close).toHaveBeenCalledOnce();
  });
});

describe('runCategoryUpgradeAnnounceJob — a failed job is logged and retried', () => {
  it('logs the rows still unannounced at error and rethrows', async () => {
    const error = vi.fn();
    const failure = new Error('boom');
    await expect(
      runCategoryUpgradeAnnounceJob({
        announcer: { run: async () => Promise.reject(failure), remaining: async () => 42, pendingLease: async () => null },
        log: { error, info: vi.fn(), warn: vi.fn() } as never,
      }),
    ).rejects.toBe(failure);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ remaining: 42 }), expect.stringContaining('announce'));
  });
});

describe('runCategoryUpgradeAnnounceJob — a chunk still leased is announced after its lease (review of PR #2719, item 2)', () => {
  const log = () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() });

  it('when rows are left under a lease, enqueues one follow-up job, delayed past the lease, under its own id', async () => {
    const followUp = vi.fn(async (_options: unknown) => undefined);
    const endsAt = Date.UTC(2026, 11, 18, 12, 0, 0);
    await runCategoryUpgradeAnnounceJob({
      announcer: {
        run: async () => ({ announced: 0, chunks: 0 }),
        remaining: async () => 3,
        pendingLease: async () => ({ delayMs: 420_000, endsAt }),
      },
      log: log() as never,
      followUp,
    });
    expect(followUp).toHaveBeenCalledOnce();
    expect(followUp).toHaveBeenCalledWith({
      ...CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS,
      jobId: `${CATEGORY_UPGRADE_ANNOUNCE_JOB_ID}-lease-${endsAt}`,
      delay: 420_000 + CATEGORY_UPGRADE_ANNOUNCE_LEASE_MARGIN_MS,
    });
    // Not the boot job's id: BullMQ would ignore an add under the id of the job running now.
    expect(followUp.mock.calls[0]![0]).not.toMatchObject({ jobId: CATEGORY_UPGRADE_ANNOUNCE_JOB_ID });
  });

  it('enqueues nothing when everything is announced', async () => {
    const followUp = vi.fn(async () => undefined);
    await runCategoryUpgradeAnnounceJob({
      announcer: { run: async () => ({ announced: 5, chunks: 1 }), remaining: async () => 0, pendingLease: async () => null },
      log: log() as never,
      followUp,
    });
    expect(followUp).not.toHaveBeenCalled();
  });

  it('a follow-up that cannot be enqueued is logged, and the job still completes (the next boot asks again)', async () => {
    const logger = log();
    await expect(
      runCategoryUpgradeAnnounceJob({
        announcer: { run: async () => ({ announced: 0, chunks: 0 }), remaining: async () => 1, pendingLease: async () => ({ delayMs: 0, endsAt: 1 }) },
        log: logger as never,
        followUp: async () => Promise.reject(new Error('redis down')),
      }),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ error: 'redis down' }), expect.stringContaining('follow-up'));
  });
});

describe('startCategoryUpgradeAnnounce — the consumer exists only where the process runs workers', () => {
  it('builds nothing without processRunsWorkers or a queue connection', async () => {
    const attach = vi.fn();
    const base = { announcer: { run: async () => ({ announced: 0, chunks: 0 }), remaining: async () => 0, pendingLease: async () => null }, log: {} as never, attach, onClose: vi.fn() };
    expect(await startCategoryUpgradeAnnounce({ ...base, processRunsWorkers: false, moduleQueueRedis: {} as never })).toBe(false);
    expect(await startCategoryUpgradeAnnounce({ ...base, processRunsWorkers: true, moduleQueueRedis: undefined })).toBe(false);
    expect(attach).not.toHaveBeenCalled();
  });
});

describe('withCategoryRevalidationBatch — catalog:categories once per batch', () => {
  it('collects the revalidations requested inside and posts the tags once at the end', async () => {
    const revalidate = vi.fn(async () => undefined);
    const revalidator = { revalidate };
    await withCategoryRevalidationBatch(revalidator, async () => {
      for (let i = 0; i < 5; i++) void revalidateCategories(revalidator);
      await Promise.resolve();
      void revalidateCategories(revalidator);
    });
    expect(revalidate).toHaveBeenCalledOnce();
    expect(revalidate).toHaveBeenCalledWith(['catalog:categories']);
  });

  it('outside a batch posts at once, and an empty batch posts nothing', async () => {
    const revalidate = vi.fn(async () => undefined);
    await revalidateCategories({ revalidate });
    expect(revalidate).toHaveBeenCalledOnce();
    revalidate.mockClear();
    await withCategoryRevalidationBatch({ revalidate }, async () => undefined);
    expect(revalidate).not.toHaveBeenCalled();
  });
});

describe('withDeferredCategoryRevalidation — one write, one post, never awaited', () => {
  it('posts the tags its subscribers requested once, after the write, and a failed post never fails the write', async () => {
    const revalidate = vi.fn(async () => Promise.reject(new Error('storefront down')));
    const result = await withDeferredCategoryRevalidation({ revalidate }, async () => {
      void revalidateCategories({ revalidate });
      void revalidateCategories({ revalidate });
      return 'written';
    });
    expect(result).toBe('written');
    expect(revalidate).toHaveBeenCalledOnce();
    expect(revalidate).toHaveBeenCalledWith(['catalog:categories']);
  });

  it('inside an outer batch joins it: the outer batch posts once', async () => {
    const revalidate = vi.fn(async () => undefined);
    await withCategoryRevalidationBatch({ revalidate }, () =>
      withDeferredCategoryRevalidation({ revalidate }, async () => void revalidateCategories({ revalidate })),
    );
    expect(revalidate).toHaveBeenCalledOnce();
  });
});
