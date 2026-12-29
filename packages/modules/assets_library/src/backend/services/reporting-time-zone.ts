import type { ReportingTimeZonePort } from '@endora-commerce/contracts';

/** The calendar openings are counted in when `analytics` is absent. */
export const FALLBACK_REPORTING_TIME_ZONE = 'UTC';

/**
 * The time zone a file's openings are counted by day in: `analytics.reporting_time_zone`, the one
 * every daily report uses (issue #474), read through the gated port after `analytics`' presence was
 * asked. The same reader as CRM's and Projects', written again because a module may not import
 * another's internals.
 */
export function reportingTimeZoneOf(deps: {
  readonly present: () => boolean;
  readonly port: ReportingTimeZonePort;
}): () => Promise<string> {
  return async () => (deps.present() ? deps.port.timeZone() : FALLBACK_REPORTING_TIME_ZONE);
}

/** The calendar day of `at` in `timeZone`, as `YYYY-MM-DD`. */
export function dayIn(timeZone: string, at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const of = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return `${of('year')}-${of('month')}-${of('day')}`;
}

/** The `count` days ending with `last`, oldest first. */
export function daysEndingWith(last: string, count: number): string[] {
  const end = Date.parse(`${last}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    new Date(end - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10),
  );
}
