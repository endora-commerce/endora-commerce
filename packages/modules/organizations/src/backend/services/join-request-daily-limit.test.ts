import { describe, expect, it } from 'vitest';
import { assertWithinJoinRequestLimit, dailyWindowStart } from './join-request-daily-limit.js';

/** `specs/191-membership-join-requests/` T064 (research R-15) — the store day and the refusal. */
describe('the join-request daily limit', () => {
  it('starts the store day at local midnight, across a UTC date change', () => {
    // 00:30 in Warsaw (CET, UTC+1) is 23:30 UTC of the day before.
    expect(dailyWindowStart(new Date('2026-12-01T23:30:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-12-01T23:00:00.000Z');
    expect(dailyWindowStart(new Date('2026-12-01T22:59:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(dailyWindowStart(new Date('2026-07-01T12:00:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-06-30T22:00:00.000Z');
    expect(dailyWindowStart(new Date('2026-12-01T12:00:00Z'), 'UTC').toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('takes the offset midnight had, not the one of now, on a day the clocks change (FR-081)', () => {
    // 2026-03-29: Warsaw goes CET (+1) → CEST (+2) at 01:00 UTC; its midnight was still CET.
    expect(dailyWindowStart(new Date('2026-03-29T12:00:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-03-28T23:00:00.000Z');
    // 2026-10-25: Warsaw goes CEST (+2) → CET (+1) at 01:00 UTC; its midnight was still CEST.
    expect(dailyWindowStart(new Date('2026-10-25T12:00:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-10-24T22:00:00.000Z');
    // The day after each change counts from its own midnight again.
    expect(dailyWindowStart(new Date('2026-03-30T12:00:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-03-29T22:00:00.000Z');
    expect(dailyWindowStart(new Date('2026-10-26T12:00:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-10-25T23:00:00.000Z');
  });

  it('refuses at the limit with 429 ORGANIZATION_JOIN_REQUEST_LIMIT and admits below it', () => {
    expect(() => assertWithinJoinRequestLimit(19, 20)).not.toThrow();
    expect(() => assertWithinJoinRequestLimit(20, 20)).toThrow(expect.objectContaining({ statusCode: 429, code: 'ORGANIZATION_JOIN_REQUEST_LIMIT' }));
  });
});
