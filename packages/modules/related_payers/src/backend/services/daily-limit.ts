import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * `specs/182-related-payers/` FR-046 — the start of "today" for the daily limit: the latest local
 * midnight in the store's time zone, as an instant.
 */
export function dailyWindowStart(now: Date, timeZone: string): Date {
  const wall = wallClockOf(now, timeZone);
  const localMidnightAsUtc = Date.UTC(wall.year, wall.month - 1, wall.day);
  // A first guess with the offset now, corrected by the offset at that guess: on a day the clocks
  // change the two differ, and the second is the offset midnight itself had.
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
  // The wall clock, read as if it were UTC, minus the instant: the zone's offset at that instant.
  const wallAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    offsetMs: wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000,
  };
}

/**
 * FR-046 — requests plus invitations the sender's Organization sent today; at the limit the
 * next one is refused `429 RELATED_PAYER_REQUEST_LIMIT`, before the tax ID is looked up.
 */
export function assertWithinDailyLimit(sentToday: number, limit: number): void {
  if (sentToday >= limit) {
    throw new HttpError(
      429,
      ERROR_CODES.RELATED_PAYER_REQUEST_LIMIT,
      'Your organization has sent as many payer requests and invitations as it may today.',
    );
  }
}
