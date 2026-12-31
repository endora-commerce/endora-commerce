import { ERROR_CODES, isIanaTimeZone, type SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import { ORGANIZATIONS_JOIN_REQUESTS_DEFAULT_TIME_ZONE, ORGANIZATIONS_SETTING_CODES } from '../../manifest.js';

/**
 * `specs/191-membership-join-requests/` research R-15, FR-081 — the time zone
 * the daily limit's day starts in: `organizations.join_requests.time_zone`,
 * platform-wide like the other join-request settings. A module-local copy of
 * `related_payers`' `store-time-zone.ts` (a cross-module import is forbidden),
 * without its default-channel read, because this setting has no channel
 * override. A zone the runtime does not know reads as the default rather than
 * making the count throw.
 */
export function joinRequestTimeZoneOf(read: (code: string) => Promise<unknown>): () => Promise<string> {
  return async () => {
    const value = await read(ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_TIME_ZONE);
    return isIanaTimeZone(value) ? value : ORGANIZATIONS_JOIN_REQUESTS_DEFAULT_TIME_ZONE;
  };
}

/**
 * `organizations.join_requests.time_zone` must be a zone the runtime knows
 * (`isIanaTimeZone`, the statement the other time-zone validators use) — a
 * contribution into `settings`' validator registry.
 */
export function createJoinRequestTimeZoneValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'organizations',
    codes: [ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_TIME_ZONE],
    validate: async (input) => {
      if (!isIanaTimeZone(input.proposedValue)) {
        throw localizableError(
          new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The time zone must be an IANA time zone name, such as Europe/Warsaw.'),
          { moduleId: 'organizations', key: 'settingRefusals.timeZone' },
        );
      }
    },
  };
}
