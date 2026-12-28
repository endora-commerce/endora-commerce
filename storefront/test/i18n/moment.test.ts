import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatDay, formatDayAndTime } from '../../lib/i18n/moment';

/** Issue #2991 — the store's dates are written in the channel's time zone, not the server's. */
describe('a moment on a page', () => {
  /** Already 1 July in Warsaw, still 30 June in UTC and in New York. */
  const AT = '2026-06-30T23:30:00.000Z';

  it('is the day and hour it is in the zone of the store', () => {
    expect(formatDay(AT, 'pl-PL', 'Europe/Warsaw')).toBe('1.07.2026');
    expect(formatDay(AT, 'en-US', 'America/New_York')).toBe('6/30/2026');
    expect(formatDayAndTime(AT, 'pl-PL', 'Europe/Warsaw')).toBe('1.07.2026, 01:30:00');
    expect(formatDayAndTime(AT, 'pl-PL', 'UTC')).toBe('30.06.2026, 23:30:00');
  });

  it('is written in the default zone when the given one is unknown', () => {
    expect(formatDay(AT, 'pl-PL', 'Mars/Base')).toBe('1.07.2026');
  });
});

describe('the pages and components', () => {
  const root = resolve(__dirname, '../..');
  const filesIn = (dir: string): string[] =>
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => join(dir, file));

  it('format no moment without a zone', () => {
    const offenders = ['app', 'components', 'lib'].flatMap(filesIn).filter((file) => {
      const source = readFileSync(join(root, file), 'utf8');
      return /toLocale(Date|Time)String\([^,)]*\)|new Date\([^\n]*\)\.toLocaleString\([^,)]*\)/.test(source);
    });
    expect(offenders).toEqual([]);
  });
});
