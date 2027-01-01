import { ERROR_CODES, type SettingWriteValidationInput, type SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../manifest.js';

/**
 * `quote_requests.visibility` is one rule for the whole platform (`quote-visibility.ts` reads the
 * all-channels value). A value for one sales channel would be stored and never read — an operator
 * would believe quotes are hidden while they are not — so such a write is refused.
 */
export function createVisibilitySettingValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'quote_requests',
    codes: [QUOTE_REQUESTS_SETTING_CODES.VISIBILITY],
    async validate(input: SettingWriteValidationInput): Promise<void> {
      if (input.targetedChannelIds.length === 0) return;
      const issue = `Setting "${input.code}" applies to all sales channels; it cannot be set per channel.`;
      throw localizableError(
        new HttpError(400, ERROR_CODES.VALIDATION_FAILED, issue, [{ path: 'scope', issue }]),
        { moduleId: 'quote_requests', key: 'settingRefusals.allChannels', params: { setting: input.code } },
      );
    },
  };
}
