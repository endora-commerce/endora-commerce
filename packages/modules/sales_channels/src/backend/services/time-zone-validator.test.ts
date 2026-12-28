import { describe, expect, it } from 'vitest';
import { manifest } from '../../manifest.js';
import { createSalesChannelTimeZoneValidator } from './time-zone-validator.js';

describe('sales_channels.time_zone', () => {
  it('is declared as a string, Europe/Warsaw by default', () => {
    expect(manifest.settings?.settings.find((s) => s.code === 'sales_channels.time_zone')).toMatchObject({
      groupCode: 'sales_channels',
      valueType: 'string',
      defaultValue: 'Europe/Warsaw',
    });
  });

  it('accepts a zone the runtime knows and refuses everything else with 422', async () => {
    const validator = createSalesChannelTimeZoneValidator();
    expect(validator).toMatchObject({ contributorModuleId: 'sales_channels', codes: ['sales_channels.time_zone'] });
    const input = (proposedValue: unknown) => ({
      code: 'sales_channels.time_zone',
      ownerModuleId: 'sales_channels',
      proposedValue,
      projection: [],
      targetedChannelIds: [],
    });
    for (const zone of ['Europe/Warsaw', 'America/New_York', 'UTC']) {
      await expect(validator.validate(input(zone)), zone).resolves.toBeUndefined();
    }
    for (const value of ['', 'Mars/Base', 'CET+1', 42, null]) {
      await expect(validator.validate(input(value)), String(value)).rejects.toMatchObject({
        statusCode: 422,
        code: 'VALIDATION_FAILED',
      });
    }
  });
});
