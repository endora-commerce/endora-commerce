import { afterEach, describe, expect, it, vi } from 'vitest';
import { documentDayOf } from '@endora-commerce/contracts';
import { SettingNotRegistered, SettingOutOfScopeForChannel } from '@endora-commerce/platform/kernel';
import { createDocumentTimeZoneResolver, documentDay, momentOfIssue } from './document-day.js';

/** Issue #3424 — the day of a document, whatever zone the server runs in. */
describe('documentDay', () => {
  it.each([
    // The turn of a month, summer and winter time.
    ['2027-02-28T23:30:00Z', 'Europe/Warsaw', '2027-03-01'],
    ['2027-02-28T22:59:59Z', 'Europe/Warsaw', '2027-02-28'],
    ['2027-06-30T22:00:00Z', 'Europe/Warsaw', '2027-07-01'],
    ['2027-06-30T21:59:59Z', 'Europe/Warsaw', '2027-06-30'],
    ['2027-07-01T03:30:00Z', 'America/New_York', '2027-06-30'],
    // The turn of a year, in a zone ahead of UTC and in one behind it.
    ['2026-12-31T23:00:00Z', 'Europe/Warsaw', '2027-01-01'],
    ['2026-12-31T22:59:59Z', 'Europe/Warsaw', '2026-12-31'],
    ['2027-01-01T04:59:59Z', 'America/New_York', '2026-12-31'],
    ['2027-01-01T05:00:00Z', 'America/New_York', '2027-01-01'],
    // The nights the clocks change in Poland.
    ['2027-03-27T23:00:00Z', 'Europe/Warsaw', '2027-03-28'],
    ['2027-10-30T22:00:00Z', 'Europe/Warsaw', '2027-10-31'],
    ['2027-10-31T23:00:00Z', 'Europe/Warsaw', '2027-11-01'],
  ])('%s in %s is %s', (at, zone, day) => {
    const server = process.env['TZ'];
    try {
      for (const tz of ['UTC', 'Europe/Warsaw', 'Asia/Tokyo', 'America/Los_Angeles']) {
        process.env['TZ'] = tz;
        expect(documentDay(new Date(at), zone), `server in ${tz}`).toBe(day);
      }
    } finally {
      if (server === undefined) delete process.env['TZ'];
      else process.env['TZ'] = server;
    }
  });
});

describe('momentOfIssue', () => {
  afterEach(() => vi.useRealTimers());

  it('reads one moment in the channel’s zone, and in the shipped one without a composition', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-31T23:30:00Z') });
    const zone = async (id: string | null): Promise<string> => (id === 'us' ? 'America/New_York' : 'Europe/Warsaw');
    expect(await momentOfIssue(zone, 'us')).toEqual({ issuedAt: new Date('2026-12-31T23:30:00Z'), issuedOn: '2026-12-31' });
    expect((await momentOfIssue(zone, 'pl')).issuedOn).toBe('2027-01-01');
    expect((await momentOfIssue(undefined, null)).issuedOn).toBe('2027-01-01');
  });
});

describe('documentDayOf', () => {
  it('is the stored day, and for a document issued before it the day that was printed', () => {
    expect(documentDayOf({ issuedOn: '2027-01-01', issuedAt: '2026-12-31T23:30:00.000Z' })).toBe('2027-01-01');
    expect(documentDayOf({ issuedOn: null, issuedAt: '2026-12-31T23:30:00.000Z' })).toBe('2026-12-31');
    expect(documentDayOf({ issuedAt: new Date('2026-12-31T23:30:00.000Z') })).toBe('2026-12-31');
  });
});

describe('createDocumentTimeZoneResolver', () => {
  const failing = (error: Error) => createDocumentTimeZoneResolver({ get: () => Promise.reject(error) });

  it('is the stored zone, and the shipped one for a value that is not set or names no zone', async () => {
    const stored = (value: unknown) => createDocumentTimeZoneResolver({ get: async () => value as never });
    expect(await stored('America/New_York')('us')).toBe('America/New_York');
    for (const value of ['Mars/Base', '', null, 42]) expect(await stored(value)('us'), String(value)).toBe('Europe/Warsaw');
    for (const error of [new SettingNotRegistered('test'), new SettingOutOfScopeForChannel('test', 'us')]) {
      expect(await failing(error)('us'), error.name).toBe('Europe/Warsaw');
    }
  });

  it('dates no document when the read fails', async () => {
    await expect(momentOfIssue(failing(new Error('test')), 'us')).rejects.toThrow('test');
  });
});
