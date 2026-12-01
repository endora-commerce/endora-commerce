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

  it('refuses at the limit with 429 ORGANIZATION_JOIN_REQUEST_LIMIT and admits below it', () => {
    expect(() => assertWithinJoinRequestLimit(19, 20)).not.toThrow();
    expect(() => assertWithinJoinRequestLimit(20, 20)).toThrow(expect.objectContaining({ statusCode: 429, code: 'ORGANIZATION_JOIN_REQUEST_LIMIT' }));
  });
});
