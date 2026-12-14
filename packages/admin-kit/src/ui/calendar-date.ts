/**
 * Calendar-date arithmetic shared by `DateInput` and its calendar (issue #1881): a
 * date is a year, a month (1–12) and a day, never a `Date` at midnight, so nothing in
 * it shifts with the time zone. Internal to the kit — not published by `./ui`.
 */

export type DatePart = 'day' | 'month' | 'year';

export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function isoOf(date: CalendarDate): string {
  return `${String(date.year).padStart(4, '0')}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

/** -1, 0 or 1 as `a` is before, on or after `b`. */
export function compareDates(a: CalendarDate, b: CalendarDate): number {
  const x = isoOf(a);
  const y = isoOf(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** `date` moved by `by` days, months or years; a month or a year keeps the day in range (31 Jan + 1 month = 28 Feb). */
export function step(date: CalendarDate, part: DatePart, by: number): CalendarDate {
  if (part === 'day') {
    const next = new Date(date.year, date.month - 1, date.day + by);
    return { year: next.getFullYear(), month: next.getMonth() + 1, day: next.getDate() };
  }
  const months = date.year * 12 + (date.month - 1) + (part === 'month' ? by : by * 12);
  const year = Math.floor(months / 12);
  const month = (months % 12) + 1;
  return { year, month, day: Math.min(date.day, daysInMonth(year, month)) };
}

export function today(): CalendarDate {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

/** `date`, or the nearer bound when it falls outside `min` / `max`. */
export function clamp(date: CalendarDate, min: CalendarDate | null, max: CalendarDate | null): CalendarDate {
  const iso = isoOf(date);
  if (min && iso < isoOf(min)) return min;
  if (max && iso > isoOf(max)) return max;
  return date;
}
