import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * The daily limit of join requests per target (`specs/191-membership-join-requests/`
 * research R-15, FR-081): the target's requests **created** since the latest
 * local midnight of the store's time zone, whatever their state — an attempt
 * is an attempt. Checked in the pre-check and again inside
 * `organization.join_request.create` under a `for update` lock on the
 * target's Organization row, so two concurrent registrations cannot overshoot.
 *
 * {@link dailyWindowStart} is a module-local copy of `related_payers`'
 * `daily-limit.ts` (a cross-module import is forbidden; promoting it to the
 * platform for two callers is a separate decision, R-15).
 */

/** The instant the store day containing `now` began, in `timeZone` (an IANA name). */
export function dailyWindowStart(now: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const wallAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  const offsetMs = wallAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  const localMidnightAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'));
  return new Date(localMidnightAsUtc - offsetMs);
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
