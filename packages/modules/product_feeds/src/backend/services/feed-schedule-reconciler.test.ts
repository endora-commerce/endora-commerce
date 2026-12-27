import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TAXONOMY_FETCH_CRON } from '../../manifest.js';
import { FeedScheduleReconciler, type FeedScheduleReconcilerDeps } from './feed-schedule-reconciler.js';

function setup(cron: string, ensure = vi.fn(async (_cron: string) => undefined)) {
  const logWarn = vi.fn();
  const reconciler = new FeedScheduleReconciler({
    emFactory: () => {
      throw new Error('not read here');
    },
    scheduler: {} as FeedScheduleReconcilerDeps['scheduler'],
    taxonomyRefreshSchedule: { ensure, remove: async () => undefined },
    taxonomyRefreshSettings: { enabled: async () => true, cron: async () => cron },
    logWarn,
  });
  return { reconciler, ensure, logWarn };
}

describe('the stored taxonomy check schedule', () => {
  it('is used as it is when it is valid', async () => {
    const { reconciler, ensure, logWarn } = setup('0 3 * * *');
    expect(await reconciler.reconcileTaxonomyRefreshSchedule()).toBe('installed');
    expect(ensure).toHaveBeenCalledWith('0 3 * * *');
    expect(logWarn).not.toHaveBeenCalled();
  });

  // A repeated value (`0,0`, Sunday as `0,7`) ran on BullMQ 5 and is refused
  // by BullMQ 6 (issue #2950), so a value stored before the upgrade gives way too.
  it.each(['every monday', '* * * * * *', '0 0 30 2 *', '0,0 4 * * 1', '0 4 * * 0,7'])(
    'gives way to the default with one warning when it is %s',
    async (stored) => {
      const { reconciler, ensure, logWarn } = setup(stored);
      expect(await reconciler.reconcileTaxonomyRefreshSchedule()).toBe('installed');
      expect(ensure).toHaveBeenCalledWith(DEFAULT_TAXONOMY_FETCH_CRON);
      expect(logWarn).toHaveBeenCalledTimes(1);
      expect(logWarn.mock.calls[0]![1]).toMatchObject({ value: stored });
    },
  );

  it('quotes only the start of a long value', async () => {
    const { reconciler, logWarn } = setup('1,'.repeat(5000));
    await reconciler.reconcileTaxonomyRefreshSchedule();
    const detail = logWarn.mock.calls[0]![1] as { value: string; length: number };
    expect(detail.value).toHaveLength(65);
    expect(detail.length).toBe(10_000);
  });

  it('logs a schedule the scheduler refuses, and does not throw', async () => {
    const { reconciler, logWarn } = setup(
      '0 3 * * *',
      vi.fn(async () => {
        throw new Error('refused');
      }),
    );
    expect(await reconciler.reconcileTaxonomyRefreshSchedule()).toBe('skipped');
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(logWarn.mock.calls[0]![1]).toMatchObject({ error: 'Error: refused' });
  });
});

describe("a feed's stored schedule (issue #3486)", () => {
  function setupFeeds(crons: Record<string, string>) {
    const feeds = Object.entries(crons).map(([id, scheduleCron]) => ({
      id,
      name: `Feed ${id}`,
      enabled: true,
      scheduleCron,
      scheduleTimezone: 'Europe/Warsaw',
      nextRunAt: new Date('2026-12-28T02:00:00Z') as Date | null,
    }));
    const next = new Date('2026-12-29T02:00:00Z');
    // What an older release left in Redis: a scheduler for every feed.
    const inRedis = new Set(feeds.map((feed) => feed.id));
    const scheduler = {
      upsert: vi.fn(async (spec: { productFeedId: string }) => void inRedis.add(spec.productFeedId)),
      remove: vi.fn(async (id: string) => void inRedis.delete(id)),
      list: async () => [...inRedis].map((productFeedId) => ({ productFeedId, pattern: '', timezone: null, nextRunAt: next })),
      reconcile: async (specs: { productFeedId: string }[]) => {
        const wanted = new Set(specs.map((spec) => spec.productFeedId));
        for (const id of [...inRedis]) if (!wanted.has(id)) inRedis.delete(id);
        return { upserted: specs.length, removed: 0, failed: 0 };
      },
    };
    const em = {
      find: async () => feeds,
      findOne: async (_entity: unknown, where: { id: string }) => feeds.find((feed) => feed.id === where.id) ?? null,
      flush: async () => undefined,
    };
    const logWarn = vi.fn();
    const reconciler = new FeedScheduleReconciler({
      emFactory: () => em as never,
      scheduler: scheduler as unknown as FeedScheduleReconcilerDeps['scheduler'],
      logWarn,
    });
    return { reconciler, feeds, inRedis, next, logWarn, scheduler };
  }

  it('loses its scheduler and its next run at the start when BullMQ cannot read it, and the others keep theirs', async () => {
    const { reconciler, feeds, inRedis, next, logWarn } = setupFeeds({ good: '0 3 * * *', repeated: '0,0 3 * * *' });
    await reconciler.reconcile();
    expect([...inRedis]).toEqual(['good']);
    expect(feeds.map((feed) => feed.nextRunAt)).toEqual([next, null]);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(logWarn.mock.calls[0]![1]).toMatchObject({ feedId: 'repeated', feed: 'Feed repeated', value: '0,0 3 * * *' });
  });

  it('is removed after a save of the feed that leaves it as it is', async () => {
    const { reconciler, feeds, inRedis, scheduler } = setupFeeds({ repeated: '0,0 3 * * *' });
    await reconciler.syncOne('repeated');
    expect([...inRedis]).toEqual([]);
    expect(feeds[0]!.nextRunAt).toBeNull();
    expect(scheduler.upsert).not.toHaveBeenCalled();
  });
});
