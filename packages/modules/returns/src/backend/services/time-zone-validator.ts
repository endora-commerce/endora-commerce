import { z } from 'zod';
import { ERROR_CODES, isIanaTimeZone, type SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { RETURNS_DEFAULT_TIME_ZONE, RETURNS_SETTING_CODES } from '../../manifest.js';

/**
 * `returns.time_zone` must be a time zone the runtime knows (`isIanaTimeZone`,
 * the statement the reporting time zone uses too): the free-return window and
 * the withdrawal period count calendar days in it, and an unknown zone would
 * make the counting throw a `RangeError` (issue #905). `tasks`'
 * `time-zone-validator.ts`, copied — a module's internals are not another
 * module's to import, and the helper is too small to widen the platform's
 * published surface for.
 */
export function isKnownTimeZone(value: unknown): value is string {
  return isIanaTimeZone(value);
}

export function createReturnsTimeZoneValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'returns',
    codes: [RETURNS_SETTING_CODES.TIME_ZONE],
    validate: async (input) => {
      if (!isKnownTimeZone(input.proposedValue)) {
        throw new HttpError(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          'The time zone must be an IANA time zone name, such as Europe/Warsaw.',
        );
      }
    },
  };
}

/**
 * `returns.time_zone` for a sales channel: an unknown or unreadable value
 * falls back to the manifest default, as the return windows count it. One
 * reader for the plugin's services and for `returnCaseCommandPort`, which
 * names a complaint's agreed day in it (issue #2754).
 */
export function createReturnsTimeZoneResolver(
  settings: Pick<SettingsReadPort, 'get'>,
): (salesChannelId: string) => Promise<string> {
  return async (salesChannelId) => {
    try {
      const value = await settings.get(RETURNS_SETTING_CODES.TIME_ZONE, salesChannelId, z.string());
      return isKnownTimeZone(value) ? value : RETURNS_DEFAULT_TIME_ZONE;
    } catch {
      return RETURNS_DEFAULT_TIME_ZONE;
    }
  };
}
