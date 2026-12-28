import { describe, expect, it } from 'vitest';
import { formatMoment, salesChannelTimeZoneFor, salesChannelTimeZoneOf } from './sales-channel-time-zone.js';

/** 23:30 in UTC on 30 June: already 1 July in Warsaw, still 30 June in New York. */
const AT = '2026-06-30T23:30:00.000Z';

describe('salesChannelTimeZoneOf', () => {
  it('is the stored zone when the runtime knows it, else the default', () => {
    expect(salesChannelTimeZoneOf('America/New_York')).toBe('America/New_York');
    expect(salesChannelTimeZoneOf('UTC')).toBe('UTC');
    for (const value of ['Mars/Base', '', null, undefined, 7]) expect(salesChannelTimeZoneOf(value)).toBe('Europe/Warsaw');
  });
});

describe('salesChannelTimeZoneFor', () => {
  it('reads the channel it is asked about', async () => {
    const read = async (id: string | null): Promise<unknown> => (id === 'us' ? 'America/New_York' : 'Europe/Berlin');
    expect(await salesChannelTimeZoneFor(read, 'us')).toBe('America/New_York');
    expect(await salesChannelTimeZoneFor(read, null)).toBe('Europe/Berlin');
  });

  it('is the default when the setting cannot be read', async () => {
    expect(await salesChannelTimeZoneFor(() => Promise.reject(new Error('down')), 'us')).toBe('Europe/Warsaw');
  });
});

describe('formatMoment', () => {
  it('writes the day it is in the zone', () => {
    expect(formatMoment(AT, 'en-US', 'Europe/Warsaw', { dateStyle: 'long' })).toBe('July 1, 2026');
    expect(formatMoment(new Date(AT), 'en-US', 'America/New_York', { dateStyle: 'long' })).toBe('June 30, 2026');
    expect(formatMoment(AT, 'pl', 'Europe/Warsaw', { dateStyle: 'long' })).toBe('1 lipca 2026');
  });

  it('is empty for no date and for a value that is none', () => {
    for (const value of [null, undefined, '', 'soon']) {
      expect(formatMoment(value, 'en-US', 'Europe/Warsaw', { dateStyle: 'long' })).toBe('');
    }
  });

  it('falls back to English and to the default zone', () => {
    expect(formatMoment(AT, 'not a language', 'Mars/Base', { dateStyle: 'long' })).toBe('July 1, 2026');
  });
});
