import type { EntityManager } from '@mikro-orm/postgresql';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEED_CHANGE_WRITE_INTERVAL_MS, FeedChangeMarker } from './feed-change-marker.js';

function setup() {
  const execute = vi.fn(async (_sql: string, _params: unknown[], _method: string): Promise<unknown> => undefined);
  const emFactory = () => ({ getConnection: () => ({ execute }) }) as unknown as EntityManager;
  const state = { present: true };
  const logWarn = vi.fn();
  const marker = new FeedChangeMarker({ emFactory, isPresent: () => state.present, logWarn });
  /** `[every channel, channel ids]` of each statement. */
  const writes = () => execute.mock.calls.map(([, params]) => params);
  return { execute, marker, state, logWarn, writes };
}

describe('recording a change on the feeds (issue #439)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('writes the first change at once and gathers 10,000 more into one statement', async () => {
    const { marker, writes } = setup();
    await marker.mark({ channelId: 'a' });
    expect(writes()).toEqual([[false, 'a']]);
    for (let i = 0; i < 10_000; i += 1) await marker.mark({ channelId: i % 2 ? 'a' : 'b' });
    expect(writes()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(FEED_CHANGE_WRITE_INTERVAL_MS);
    expect(writes()).toEqual([[false, 'a'], [false, 'b,a']]);
    await vi.advanceTimersByTimeAsync(10 * FEED_CHANGE_WRITE_INTERVAL_MS);
    expect(writes()).toHaveLength(2);
  });

  it('names every channel once one change of the batch does', async () => {
    const { marker, writes } = setup();
    await marker.mark({ channelId: 'a' });
    await marker.mark('every-channel');
    await marker.mark({ channelId: 'b' });
    await vi.advanceTimersByTimeAsync(FEED_CHANGE_WRITE_INTERVAL_MS);
    expect(writes()[1]).toEqual([true, '']);
  });

  it('writes nothing once the module is off, the gathered changes included', async () => {
    const { marker, state, writes } = setup();
    await marker.mark('every-channel');
    await marker.mark('every-channel');
    state.present = false;
    await vi.advanceTimersByTimeAsync(FEED_CHANGE_WRITE_INTERVAL_MS);
    expect(writes()).toHaveLength(1);
  });

  it('writes what is gathered when the process stops', async () => {
    const { marker, writes } = setup();
    await marker.mark({ channelId: 'a' });
    await marker.mark({ channelId: 'b' });
    await marker.close();
    expect(writes()[1]).toEqual([false, 'b']);
    await vi.advanceTimersByTimeAsync(FEED_CHANGE_WRITE_INTERVAL_MS);
    expect(writes()).toHaveLength(2);
  });

  it('does not fail the write that announced the change', async () => {
    const { execute, marker, logWarn } = setup();
    execute.mockRejectedValueOnce(new Error('gone'));
    await expect(marker.mark('every-channel')).resolves.toBeUndefined();
    expect(logWarn).toHaveBeenCalledOnce();
  });
});
