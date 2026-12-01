import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * The daily limit of join requests per target (`specs/191-membership-join-requests/`
 * research R-15, FR-081): the target's requests **created** since the latest
 * local midnight of the store's time zone, whatever their state — an attempt
 * is an attempt. Checked in the pre-check and again inside
 * `organization.join_request.create` under a `for update` lock on the
 * target's Organization row, so two concurrent registrations cannot overshoot.
 * Requests an organization merge moved to this target count for the store day
 * they were created (research R-15): only on the merge's day, and failing closed.
 *
 * {@link dailyWindowStart} began as a module-local copy of `related_payers`'
 * `daily-limit.ts` (a cross-module import is forbidden; promoting it to the
 * platform for two callers is a separate decision, R-15). Unlike that copy it
 * takes the UTC offset midnight itself had, so on a day the clocks change the
 * window is not an hour too long or too short.
 */

/** The instant the store day containing `now` began, in `timeZone` (an IANA name). */
export function dailyWindowStart(now: Date, timeZone: string): Date {
  const wall = wallClockOf(now, timeZone);
  const localMidnightAsUtc = Date.UTC(wall.year, wall.month - 1, wall.day);
  // A first guess with today's offset, corrected by the offset at that guess:
  // across a change at night the two differ, and the second is midnight's.
  const guess = new Date(localMidnightAsUtc - wall.offsetMs);
  return new Date(localMidnightAsUtc - wallClockOf(guess, timeZone).offsetMs);
}

/** The wall-clock date of `instant` in `timeZone`, and that zone's UTC offset then. */
function wallClockOf(instant: Date, timeZone: string): { year: number; month: number; day: number; offsetMs: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const wallAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    offsetMs: wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000,
  };
}

/** `429 ORGANIZATION_JOIN_REQUEST_LIMIT` when the target already received `limit` requests today. */
export function assertWithinJoinRequestLimit(createdToday: number, limit: number): void {
  if (createdToday >= limit) {
    throw new HttpError(
      429,
      ERROR_CODES.ORGANIZATION_JOIN_REQUEST_LIMIT,
      'Too many requests to join this company today. Please try again tomorrow.',
    );
  }
}
