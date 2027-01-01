import { z } from 'zod';
import {
  ERROR_CODES,
  SALES_CHANNEL_TIME_ZONE_SETTING,
  isIanaTimeZone,
  salesChannelTimeZoneFor,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { RETURNS_SETTING_CODES } from '../../manifest.js';

/**
 * `returns.time_zone` must be a time zone the runtime knows (`isIanaTimeZone`,
 * the statement the reporting time zone uses too): the free-return window and
 * the withdrawal period count calendar days in it, and an unknown zone would
 * make the counting throw a `RangeError` (issue #905). `tasks`'
 * `time-zone-validator.ts`, copied — a module's internals are not another
 * module's to import, and the helper is too small to widen the platform's
 * published surface for.
 *
 * Empty is accepted: the periods then count in the sales channel's own zone (issue #2991).
 */
export function isKnownTimeZone(value: unknown): value is string {
  return isIanaTimeZone(value);
}

export function createReturnsTimeZoneValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'returns',
    codes: [RETURNS_SETTING_CODES.TIME_ZONE],
    validate: async (input) => {
      if (input.proposedValue !== '' && !isKnownTimeZone(input.proposedValue)) {
        throw localizableError(
          new HttpError(
            422,
            ERROR_CODES.VALIDATION_FAILED,
            'The time zone must be an IANA time zone name, such as Europe/Warsaw, or empty.',
          ),
          { moduleId: 'returns', key: 'settingRefusals.timeZone' },
        );
      }
    },
  };
}

/**
 * `returns.time_zone` for a sales channel: an explicit zone wins, and an empty,
 * unknown or unreadable value is the channel's own zone (`sales_channels.time_zone`,
 * issue #2991), so that a period ends on the day the customer reads. One
 * reader for the plugin's services and for `returnCaseCommandPort`, which
 * names a complaint's agreed day in it (issue #2754).
 */
export function createReturnsTimeZoneResolver(
  settings: Pick<SettingsReadPort, 'get'>,
): (salesChannelId: string) => Promise<string> {
  const channelTimeZone = createChannelTimeZoneResolver(settings);
  return async (salesChannelId) => {
    try {
      const value = await settings.get(RETURNS_SETTING_CODES.TIME_ZONE, salesChannelId, z.string());
      if (isKnownTimeZone(value)) return value;
    } catch {
      // The channel's zone below.
    }
    return channelTimeZone(salesChannelId);
  };
}

/** The zone a channel shows its dates in (issue #2991): the filing date of the e-mails. */
export function createChannelTimeZoneResolver(
  settings: Pick<SettingsReadPort, 'get'>,
): (salesChannelId: string) => Promise<string> {
  return (salesChannelId) =>
    salesChannelTimeZoneFor((id) => settings.get(SALES_CHANNEL_TIME_ZONE_SETTING, id, z.string()), salesChannelId);
}
