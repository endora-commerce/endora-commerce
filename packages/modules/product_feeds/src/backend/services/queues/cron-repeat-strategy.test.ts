import { defaultRepeatStrategy } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { cronRepeatStrategy, nextRunOf } from './cron-repeat-strategy.js';

/** Issue #3486 — the loop itself is held by `backend/test/integration/product_feeds/stopped-schedule.test.ts`. */
describe('when a job with a cron schedule is due again', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');

  it.each(['0,0 3 * * *', '0 0 * * 0,7', '0 0 30 2 *'])('is never for %s, which BullMQ cannot run', async (pattern) => {
    expect(await cronRepeatStrategy(now, { pattern, tz: 'Europe/Warsaw' })).toBeUndefined();
  });

  it('is the time BullMQ computes for a schedule it reads', async () => {
    const options = { pattern: '0 3 * * *', tz: 'Europe/Warsaw' };
    expect(await cronRepeatStrategy(now, options)).toBe(defaultRepeatStrategy(now, options));
    expect(await cronRepeatStrategy(now, options)).toBe(Date.parse('2026-12-28T02:00:00Z'));
  });
});

describe('the next run of a feed, asked when the feed is read (issue #3488)', () => {
  const feed = { enabled: true, scheduleCron: '0 3 * * *', scheduleTimezone: 'Europe/Warsaw' };
  const at = (now: string, over: Partial<typeof feed> | { scheduleCron: null } = {}): string | null =>
    nextRunOf({ ...feed, ...over }, new Date(now))?.toISOString() ?? null;

  it('is the one after a run that has just happened', () => {
    expect(at('2026-12-28T01:59:00Z')).toBe('2026-12-28T02:00:00.000Z');
    expect(at('2026-12-28T02:00:01Z')).toBe('2026-12-29T02:00:00.000Z');
  });

  it('keeps the hour on the wall across a change of the clocks', () => {
    expect(at('2027-03-28T12:00:00Z')).toBe('2027-03-29T01:00:00.000Z');
  });

  it('is absent for a feed that is off, has no schedule, or has one that cannot run', () => {
    const now = '2026-12-27T12:00:00Z';
    expect(at(now, { enabled: false })).toBeNull();
    expect(at(now, { scheduleCron: null })).toBeNull();
    expect(at(now, { scheduleCron: '0,0 3 * * *' })).toBeNull();
  });
});
