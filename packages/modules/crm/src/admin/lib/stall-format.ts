/**
 * How a stalled Opportunity's mark is worded (`specs/224-crm-stalled-opportunities/`
 * `contracts/admin-ui.md` §2). A day is a 24-hour period (owner ruling on OQ-2), so the days
 * shown are whole 24-hour periods since the stay began, and `Intl` words the unit and its plural
 * in the language on screen — no unit word is hand-written in either language.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole 24-hour periods from `enteredAt` to `now`; never negative. */
export function stallDays(enteredAt: string, now: number = Date.now()): number {
  const start = Date.parse(enteredAt);
  if (Number.isNaN(start)) return 0;
  return Math.max(0, Math.floor((now - start) / DAY_MS));
}

/**
 * `count` days as a person reads it, in the language on screen ("7 days", "7 dni"). `short` is
 * the board card's form — `Intl`'s own abbreviation, which in English and Polish is still the word.
 */
export function daysLabel(count: number, language: string, display: 'long' | 'short' = 'long'): string {
  return new Intl.NumberFormat(language, { style: 'unit', unit: 'day', unitDisplay: display }).format(count);
}
