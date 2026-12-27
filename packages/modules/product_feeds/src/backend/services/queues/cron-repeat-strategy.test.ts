import { defaultRepeatStrategy } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { cronRepeatStrategy } from './cron-repeat-strategy.js';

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
