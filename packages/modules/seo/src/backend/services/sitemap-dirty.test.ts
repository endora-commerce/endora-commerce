import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import {
  createRedisSitemapMarkStore,
  createSitemapChangeNotifier,
  SITEMAP_COLLECTED_IDS_LIMIT,
  type SitemapChangeNotifierDeps,
} from './sitemap-dirty.js';

/** `specs/217-sitemap-index/` T032 — what a source's `notify` does. The store's scripts run on a real Redis in `sitemap-freshness`. */
describe('createSitemapChangeNotifier', () => {
  const setup = (over: Partial<SitemapChangeNotifierDeps> = {}) => {
    const calls: unknown[][] = [];
    const redis = {
      zadd: vi.fn(async (...args: unknown[]) => { calls.push(['zadd', ...args]); return 1; }),
      sadd: vi.fn(async (...args: unknown[]) => { calls.push(['sadd', ...args]); return 1; }),
    };
    const deps = {
      isPresent: () => true,
      marks: createRedisSitemapMarkStore(redis as unknown as Redis, 'k:'),
      activeChannelIds: vi.fn(async () => ['c1', 'c2']),
      markStale: vi.fn<SitemapChangeNotifierDeps['markStale']>(),
      wake: vi.fn(() => { calls.push(['wake']); }),
      log: { error: vi.fn() },
      now: () => 42,
      ...(over as object),
    };
    return { calls, redis, deps, notify: createSitemapChangeNotifier(deps) };
  };

  it('marks the ids, then the type, then the channel, and wakes the worker last', async () => {
    const { calls, deps, notify } = setup();
    notify('widgets', { salesChannelIds: ['c1'], entityIds: ['a', 'b'] });
    await vi.waitFor(() => expect(deps.wake).toHaveBeenCalledTimes(1));
    expect(calls).toEqual([
      ['zadd', 'k:pending:c1:widgets', 'LT', 42, 'a', 42, 'b'],
      ['sadd', 'k:dirty-types:c1', 'widgets'],
      ['sadd', 'k:dirty-channels', 'c1'],
      ['wake'],
    ]);
    expect(deps.activeChannelIds).not.toHaveBeenCalled();
  });

  it('marks every active channel for no channel ids, and the whole type for no entity ids', async () => {
    const { calls, deps, notify } = setup();
    notify('widgets', { salesChannelIds: null, entityIds: null });
    await vi.waitFor(() => expect(deps.wake).toHaveBeenCalled());
    expect(calls.filter(([name]) => name === 'zadd')).toEqual([
      ['zadd', 'k:pending:c1:widgets', 'LT', 42, '*'],
      ['zadd', 'k:pending:c2:widgets', 'LT', 42, '*'],
    ]);
  });

  it('collects what is reported while it writes, and a whole-type mark replaces its ids', async () => {
    const { calls, deps, notify } = setup();
    for (let i = 0; i < 500; i += 1) notify('widgets', { salesChannelIds: null, entityIds: [`p${i}`] });
    await vi.waitFor(() => expect(deps.wake).toHaveBeenCalledTimes(2));
    expect(deps.activeChannelIds).toHaveBeenCalledTimes(2);
    const marked = calls.filter((c) => c[0] === 'zadd' && c[1] === 'k:pending:c1:widgets').flatMap((c) => c.slice(3).filter((_, i) => i % 2 === 1));
    expect(new Set(marked).size).toBe(500);

    calls.length = 0;
    notify('gadgets', { salesChannelIds: ['c1'], entityIds: ['x'] });
    notify('widgets', { salesChannelIds: ['c1'], entityIds: ['a'] });
    notify('widgets', { salesChannelIds: ['c1'], entityIds: null });
    await vi.waitFor(() => expect(deps.wake).toHaveBeenCalledTimes(4));
    expect(calls.filter((c) => c[1] === 'k:pending:c1:widgets')).toEqual([['zadd', 'k:pending:c1:widgets', 'LT', 42, '*']]);
  });

  it('while Redis is slow, holds no more ids than the limit: above it the type is marked whole', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { calls, redis, deps, notify } = setup();
    redis.zadd.mockImplementationOnce(async (...args: unknown[]) => { calls.push(['zadd', ...args]); await held; return 1; });
    notify('widgets', { salesChannelIds: ['c1'], entityIds: ['first'] });
    for (let i = 0; i <= SITEMAP_COLLECTED_IDS_LIMIT; i += 1) notify('widgets', { salesChannelIds: ['c1'], entityIds: [`p${i}`] });
    notify('gadgets', { salesChannelIds: ['c1'], entityIds: ['x'] });
    release();
    await vi.waitFor(() => expect(deps.wake).toHaveBeenCalledTimes(2));
    expect(calls.filter((c) => c[0] === 'zadd')).toEqual([
      ['zadd', 'k:pending:c1:widgets', 'LT', 42, 'first'],
      ['zadd', 'k:pending:c1:widgets', 'LT', 42, '*'],
      ['zadd', 'k:pending:c1:gadgets', 'LT', 42, 'x'],
    ]);
  });

  it('keeps the ids up to the limit', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { calls, redis, deps, notify } = setup();
    redis.zadd.mockImplementationOnce(async (...args: unknown[]) => { calls.push(['zadd', ...args]); await held; return 1; });
    notify('widgets', { salesChannelIds: ['c1'], entityIds: ['first'] });
    for (let i = 0; i < SITEMAP_COLLECTED_IDS_LIMIT; i += 1) notify('widgets', { salesChannelIds: ['c1'], entityIds: [`p${i}`] });
    release();
    await vi.waitFor(() => expect(deps.wake).toHaveBeenCalledTimes(2));
    const marked = calls.slice(1).filter((c) => c[0] === 'zadd').flatMap((c) => c.slice(3).filter((_, i) => i % 2 === 1));
    expect(marked).toHaveLength(SITEMAP_COLLECTED_IDS_LIMIT);
    expect(marked).not.toContain('*');
  });

  it('writes nothing while seo is off, and nothing for a change that names nothing', async () => {
    let present = false;
    const { calls, deps, notify } = setup({ isPresent: () => present });
    notify('widgets', { salesChannelIds: null, entityIds: null });
    present = true;
    notify('widgets', { salesChannelIds: [], entityIds: null });
    notify('widgets', { salesChannelIds: null, entityIds: [] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toEqual([]);
    expect(deps.markStale).not.toHaveBeenCalled();
  });

  it('logs a failure, never throws it, and still marks the next change', async () => {
    const { calls, redis, deps, notify } = setup();
    redis.zadd.mockRejectedValueOnce(new Error('redis is away'));
    expect(() => notify('widgets', { salesChannelIds: ['c1'], entityIds: ['a'] })).not.toThrow();
    await vi.waitFor(() => expect(deps.log.error).toHaveBeenCalledTimes(1));
    expect(deps.wake).not.toHaveBeenCalled();
    notify('widgets', { salesChannelIds: ['c1'], entityIds: ['b'] });
    await vi.waitFor(() => expect(deps.wake).toHaveBeenCalledTimes(1));
    expect(calls[0]).toEqual(['zadd', 'k:pending:c1:widgets', 'LT', 42, 'b']);
  });

  it('without a queue only remembers the channels as stale', () => {
    const { calls, deps, notify } = setup({ marks: null });
    notify('widgets', { salesChannelIds: ['c1'], entityIds: ['a'] });
    notify('widgets', { salesChannelIds: null, entityIds: null });
    expect(deps.markStale.mock.calls).toEqual([[['c1']], [null]]);
    expect(calls).toEqual([]);
  });
});
