/**
 * How the analytics screen says a duration and a month. Pure functions: the
 * screen's tests and the screen read the same ones. The range presets are the
 * kit's (`@endora-commerce/admin-kit/lib`, issue #464).
 */

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

function unit(value: number, name: 'minute' | 'hour' | 'day', language: string, digits: number): string {
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: name,
    unitDisplay: 'long',
    maximumFractionDigits: digits,
  }).format(value);
}

/**
 * A duration as a person reads it, in the language on screen: minutes under an
 * hour, hours under two days, days from there on. `Intl` supplies the unit and
 * its plural form, so no unit word is hand-written in either language.
 */
export function durationLabel(seconds: number, language: string): string {
  const value = Math.max(0, seconds);
  if (value < HOUR) return unit(Math.round(value / MINUTE), 'minute', language, 0);
  if (value < 2 * DAY) return unit(value / HOUR, 'hour', language, 1);
  return unit(value / DAY, 'day', language, 1);
}

/** Seconds as days, to two decimals — what a chart axis in days plots. */
export function daysOf(seconds: number): number {
  return Math.round((Math.max(0, seconds) / DAY) * 100) / 100;
}

/** `YYYY-MM` as the month's name and the year, in the language on screen. */
export function monthLabel(month: string, language: string): string {
  const [year, index] = month.split('-').map(Number);
  if (!year || !index) return month;
  return new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, index - 1, 1)),
  );
}

/**
 * Every period of a range, oldest first — `YYYY-MM-DD` days or `YYYY-MM` months — so a chart of
 * stalls over time has an axis without gaps (`specs/224-crm-stalled-opportunities/` FR-051). The
 * range's two dates are already days of the reporting time zone's calendar.
 */
export function periodsOf(from: string, to: string, bucket: 'day' | 'month'): string[] {
  const first = Date.parse(`${from}T00:00:00.000Z`);
  const last = Date.parse(`${to}T00:00:00.000Z`);
  if (Number.isNaN(first) || Number.isNaN(last) || last < first) return [];
  const periods: string[] = [];
  if (bucket === 'day') {
    for (let day = first; day <= last; day += DAY * 1000) periods.push(new Date(day).toISOString().slice(0, 10));
    return periods;
  }
  const cursor = new Date(first);
  cursor.setUTCDate(1);
  while (cursor.getTime() <= last) {
    periods.push(cursor.toISOString().slice(0, 7));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return periods;
}

/** The calendar date an instant falls on in `timeZone`, `YYYY-MM-DD` — "recorded from …". */
export function calendarDateIn(instant: string, timeZone: string | null): string {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return instant;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone ?? 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** A `YYYY-MM-DD` day as a chart's axis says it — day and short month, no year. */
export function shortDayLabel(day: string, language: string): string {
  const instant = Date.parse(`${day}T00:00:00.000Z`);
  if (Number.isNaN(instant)) return day;
  return new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(instant);
}

/** `YYYY-MM` as a chart's axis says it — short month and year. */
export function shortMonthLabel(month: string, language: string): string {
  const [year, index] = month.split('-').map(Number);
  if (!year || !index) return month;
  return new Intl.DateTimeFormat(language, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, index - 1, 1)),
  );
}
