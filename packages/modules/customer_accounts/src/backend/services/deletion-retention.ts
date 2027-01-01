import {
  CUSTOMER_DELETION_RETENTION_DAYS_SETTING,
  customerDeletionRetentionDays,
  ERROR_CODES,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import type { SalesChannelResolutionPort, SettingsReadPort } from '@endora-commerce/platform/kernel';

/**
 * After how many days a deleted account is anonymized: the setting, read for the system-default channel.
 *
 * A read that fails throws: an anonymization cannot be undone, so the run fails and the next one reads
 * again rather than taking the default for an operator's longer period.
 */
export function deletionRetentionDaysReader(
  settings: Pick<SettingsReadPort, 'getMany'>,
  channels: Pick<SalesChannelResolutionPort, 'getSystemDefault'>,
): () => Promise<number> {
  const code = CUSTOMER_DELETION_RETENTION_DAYS_SETTING;
  return async () => {
    const channel = await channels.getSystemDefault();
    return customerDeletionRetentionDays((await settings.getMany([code], channel.id)).get(code));
  };
}

/**
 * Refuses a period that is not a whole number of days, at least one. With 0 or less the next run would
 * anonymize every deleted account. A value already stored counts until it is changed.
 */
export function createDeletionRetentionSettingValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'customer_accounts',
    codes: [CUSTOMER_DELETION_RETENTION_DAYS_SETTING],
    async validate({ code, proposedValue }) {
      if (Number.isSafeInteger(proposedValue) && (proposedValue as number) >= 1) return;
      throw localizableError(
        new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The period has to be a whole number of days, at least 1.', { setting: code }),
        { moduleId: 'customer_accounts', key: 'settingRefusals.deletionRetentionDays' },
      );
    },
  };
}
