const DAY_MS = 24 * 60 * 60 * 1000;

/** The wall clock of `timeZone` at `at`, as the instant that reads the same in UTC. */
function wallClock(at: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  ) as Record<string, string>;
  return Date.parse(
    `${parts['year']!.padStart(4, '0')}-${parts['month']}-${parts['day']}T${parts['hour']}:${parts['minute']}:${parts['second']}Z`,
  );
}

/** An instant as the value of a `datetime-local` field that is read in `timeZone`; `''` for none. */
export function instantToField(iso: string | null, timeZone: string): string {
  return iso === null ? '' : new Date(wallClock(Date.parse(iso), timeZone)).toISOString().slice(0, 16);
}

/**
 * The instant a `datetime-local` value names in `timeZone`; `null` for an empty field. An hour the
 * clock skips in spring is moved past the gap; of an hour it repeats in autumn, the later is meant.
 * Around a change the offsets of the day before and the day after each give an instant: the later one
 * that reads as the value, or the later of both where neither does.
 */
export function fieldToInstant(value: string, timeZone: string): string | null {
  const wall = Date.parse(`${value}Z`);
  if (Number.isNaN(wall)) return null;
  const candidates = [wall - DAY_MS, wall + DAY_MS].map((near) => wall - (wallClock(near, timeZone) - near));
  const exact = candidates.filter((at) => wallClock(at, timeZone) === wall);
  return new Date(Math.max(...(exact.length > 0 ? exact : candidates))).toISOString();
}
