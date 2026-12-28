import { describe, expect, it } from 'vitest';
import { RETURNS_SETTING_CODES, manifest } from '../../manifest.js';
import {
  createChannelTimeZoneResolver,
  createReturnsTimeZoneResolver,
  createReturnsTimeZoneValidator,
  isKnownTimeZone,
} from './time-zone-validator.js';

/**
 * Issue #905 (PR 1, design D3.4) — `returns.time_zone`, the zone the
 * free-return window and the withdrawal period count calendar days in.
 */
describe('returns.time_zone', () => {
  it('is declared in the manifest as a string empty by default', () => {
    expect(RETURNS_SETTING_CODES.TIME_ZONE).toBe('returns.time_zone');
    const declared = manifest.settings?.settings.find((s) => s.code === 'returns.time_zone');
    expect(declared).toMatchObject({ groupCode: 'returns', valueType: 'string', defaultValue: '' });
  });

  it('knows IANA zones and UTC, and refuses anything else', () => {
    for (const zone of ['Europe/Warsaw', 'America/New_York', 'UTC']) {
      expect(isKnownTimeZone(zone), zone).toBe(true);
    }
    for (const value of ['', 'Mars/Olympus_Mons', 'europe/warsaw ', 42, null]) {
      expect(isKnownTimeZone(value), String(value)).toBe(false);
    }
  });

  it('answers for its one setting and refuses an unknown zone with 422', async () => {
    const validator = createReturnsTimeZoneValidator();
    expect(validator).toMatchObject({ contributorModuleId: 'returns', codes: ['returns.time_zone'] });
    const input = (proposedValue: unknown) => ({
      code: 'returns.time_zone',
      ownerModuleId: 'returns',
      proposedValue,
      projection: [],
      targetedChannelIds: [],
    });
    await expect(validator.validate(input('Europe/Warsaw'))).resolves.toBeUndefined();
    // Empty hands the counting to the channel's own zone (issue #2991).
    await expect(validator.validate(input(''))).resolves.toBeUndefined();
    await expect(validator.validate(input('Mars/Olympus_Mons'))).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
    });
  });
});

describe('the zone of a sales channel', () => {
  const settings = (values: Record<string, string>) => ({
    get: async (code: string) => {
      if (!(code in values)) throw new Error(`not set: ${code}`);
      return values[code] as never;
    },
  });
  const CHANNEL = 'sales_channels.time_zone';
  const OVERRIDE = 'returns.time_zone';

  it.each([
    ['the override', { [OVERRIDE]: 'America/New_York', [CHANNEL]: 'Asia/Tokyo' }, 'America/New_York'],
    ['the channel, with an empty override', { [OVERRIDE]: '', [CHANNEL]: 'Asia/Tokyo' }, 'Asia/Tokyo'],
    ['the channel, with an unknown override', { [OVERRIDE]: 'Mars/Base', [CHANNEL]: 'Asia/Tokyo' }, 'Asia/Tokyo'],
    ['the default, with neither readable', {}, 'Europe/Warsaw'],
  ])('counts the return days in %s', async (_name, values, zone) => {
    expect(await createReturnsTimeZoneResolver(settings(values as Record<string, string>))('ch-1')).toBe(zone);
  });

  it('shows the filing date in the channel zone whatever the override', async () => {
    const resolve = createChannelTimeZoneResolver(settings({ [OVERRIDE]: 'America/New_York', [CHANNEL]: 'Asia/Tokyo' }));
    expect(await resolve('ch-1')).toBe('Asia/Tokyo');
  });
});
