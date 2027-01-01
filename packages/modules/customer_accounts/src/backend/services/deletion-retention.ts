import {
  CUSTOMER_DELETION_RETENTION_DAYS_SETTING,
  DEFAULT_CUSTOMER_DELETION_RETENTION_DAYS,
} from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort, SettingsReadPort } from '@endora-commerce/platform/kernel';

/**
 * After how many days a deleted account is anonymized: the setting, read for the system-default channel.
 *
 * Only a setting that is not registered or holds no usable number answers the default. A read that fails
 * throws: an anonymization cannot be undone, so the run fails and the next one reads again rather than
 * taking the default for an operator's longer period.
 */
export function deletionRetentionDaysReader(
  settings: Pick<SettingsReadPort, 'getMany'>,
  channels: Pick<SalesChannelResolutionPort, 'getSystemDefault'>,
): () => Promise<number> {
  const code = CUSTOMER_DELETION_RETENTION_DAYS_SETTING;
  return async () => {
    const channel = await channels.getSystemDefault();
    const read = (await settings.getMany([code], channel.id)).get(code);
    return read?.ok === true && typeof read.value === 'number' && Number.isFinite(read.value)
      ? read.value
      : DEFAULT_CUSTOMER_DELETION_RETENTION_DAYS;
  };
}
