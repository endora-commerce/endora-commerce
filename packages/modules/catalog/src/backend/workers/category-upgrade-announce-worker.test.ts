import { describe, expect, it, vi } from 'vitest';
import {
  CATEGORY_UPGRADE_ANNOUNCE_JOB_ID,
  CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS,
  enqueueCategoryUpgradeAnnounce,
  runCategoryUpgradeAnnounceJob,
  startCategoryUpgradeAnnounce,
} from './category-upgrade-announce-worker.js';
import { revalidateCategories, withCategoryRevalidationBatch } from '../services/category-revalidation-batch.js';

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

describe('runCategoryUpgradeAnnounceJob — a failed job is logged and retried', () => {
  it('logs the rows still unannounced at error and rethrows', async () => {
    const error = vi.fn();
    const failure = new Error('boom');
    await expect(
      runCategoryUpgradeAnnounceJob({
        announcer: { run: async () => Promise.reject(failure), remaining: async () => 42 },
        log: { error, info: vi.fn(), warn: vi.fn() } as never,
        scope: (fn) => fn(),
      }),
    ).rejects.toBe(failure);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ remaining: 42 }), expect.stringContaining('announce'));
  });
});

describe('startCategoryUpgradeAnnounce — the consumer exists only where the process runs workers', () => {
  it('builds nothing without processRunsWorkers or a queue connection', async () => {
    const attach = vi.fn();
    const base = { announcer: { run: async () => ({ announced: 0, chunks: 0 }), remaining: async () => 0 }, log: {} as never, attach, onClose: vi.fn() };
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
