import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_HIT_CHANNELS,
  MAX_HIT_RULES_PER_CHANNEL,
  createRedirectHitAggregator,
  recordRedirectHit,
} from '../../lib/redirects/telemetry';

/**
 * `specs/213-url-redirects/` T054 — the in-process hit counter of the middleware
 * (`contracts/storefront-map.md` §5; FR-035). Counting touches no network: the flush to
 * `POST /api/v1/storefront/url-redirects/telemetry` is held by `not-found-reporter.test.ts` (T093).
 * Counts are per channel and rule, with the last time; bounded so a process cannot grow them
 * without limit; drained as one batch per channel.
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

function aggregator(start = 1_000) {
  let now = start;
  const counter = createRedirectHitAggregator({ now: () => now });
  return { counter, advance: (ms: number) => (now += ms) };
}

describe('the hit counter', () => {
  it('counts per channel and rule, with the last hit', () => {
    const { counter, advance } = aggregator();
    counter.record('b2b', 'rule-a');
    advance(10);
    counter.record('b2b', 'rule-a');
    counter.record('b2b', 'rule-b');
    counter.record(undefined, 'rule-a');
    expect(counter.drain()).toEqual([
      {
        channelCode: 'b2b',
        hits: [
          { ruleId: 'rule-a', count: 2, lastAt: new Date(1_010).toISOString() },
          { ruleId: 'rule-b', count: 1, lastAt: new Date(1_010).toISOString() },
        ],
        dropped: 0,
      },
      { channelCode: undefined, hits: [{ ruleId: 'rule-a', count: 1, lastAt: new Date(1_010).toISOString() }], dropped: 0 },
    ]);
  });

  it('is emptied by a drain', () => {
    const { counter } = aggregator();
    counter.record('b2b', 'rule-a');
    counter.drain();
    expect(counter.drain()).toEqual([]);
  });

  it('holds at most the bound of rules per channel; the rest are counted as dropped', () => {
    const { counter } = aggregator();
    for (let i = 0; i < MAX_HIT_RULES_PER_CHANNEL + 5; i += 1) counter.record('b2b', `rule-${i}`);
    counter.record('b2b', 'rule-0');
    const [batch] = counter.drain();
    expect(batch?.hits).toHaveLength(MAX_HIT_RULES_PER_CHANNEL);
    expect(batch?.dropped).toBe(5);
    expect(batch?.hits[0]).toMatchObject({ ruleId: 'rule-0', count: 2 });
  });

  it('holds at most the bound of channels; a hit on another channel is not kept', () => {
    const { counter } = aggregator();
    for (let i = 0; i < MAX_HIT_CHANNELS + 3; i += 1) counter.record(`channel-${i}`, 'rule-a');
    expect(counter.drain()).toHaveLength(MAX_HIT_CHANNELS);
  });

  it('sends nothing by counting: only the flush sends (T093, T098)', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    recordRedirectHit('b2b', 'rule-a');
    recordRedirectHit(undefined, 'rule-b');
    expect(fetch).not.toHaveBeenCalled();
  });
});
