import {
  ERROR_CODES,
  SALES_CHANNEL_TIME_ZONE_SETTING,
  isIanaTimeZone,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';

/**
 * `sales_channels.time_zone` must be a time zone the runtime knows (issue #2991): every date the
 * channel shows is written in it, and a reader can only replace an unknown zone with the default.
 */
export function createSalesChannelTimeZoneValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'sales_channels',
    codes: [SALES_CHANNEL_TIME_ZONE_SETTING],
    validate: async (input) => {
      if (!isIanaTimeZone(input.proposedValue)) {
        throw localizableError(
          new HttpError(
            422,
            ERROR_CODES.VALIDATION_FAILED,
            'The time zone must be an IANA time zone name, such as Europe/Warsaw.',
          ),
          { moduleId: 'sales_channels', key: 'settingRefusals.timeZone' },
        );
      }
    },
  };
}
