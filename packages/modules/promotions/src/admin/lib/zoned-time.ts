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
 */
export function fieldToInstant(value: string, timeZone: string): string | null {
  const wall = Date.parse(`${value}Z`);
  if (Number.isNaN(wall)) return null;
  const first = wall - (wallClock(wall, timeZone) - wall);
  return new Date(wall - (wallClock(first, timeZone) - first)).toISOString();
}
