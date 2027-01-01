import {
  ERROR_CODES,
  KEPT_DATA_RETENTION_YEARS_BOUNDS,
  KEPT_DATA_RETENTION_YEARS_SETTING,
  type KeptDataRetentionPort,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import type { SalesChannelResolutionPort, SettingsReadPort } from '@endora-commerce/platform/kernel';

const { min, max } = KEPT_DATA_RETENTION_YEARS_BOUNDS;

const isRetentionYears = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/**
 * `keptDataRetentionPort` (issue #3938): the setting, read for the system-default channel, so one value holds
 * for the whole shop. It answers no default of its own: a caller deletes by this number, and a deletion cannot
 * be undone.
 */
export function createKeptDataRetentionPort(
  settings: Pick<SettingsReadPort, 'getMany'>,
  channels: Pick<SalesChannelResolutionPort, 'getSystemDefault'>,
): KeptDataRetentionPort {
  const code = KEPT_DATA_RETENTION_YEARS_SETTING;
  return {
    async years() {
      const channel = await channels.getSystemDefault();
      const read = (await settings.getMany([code], channel.id)).get(code);
      if (read?.ok === true && isRetentionYears(read.value)) return read.value;
      throw new Error(`The setting ${code} cannot be read, so nothing is deleted by it.`);
    },
  };
}

/** Refuses anything but {@link KEPT_DATA_RETENTION_YEARS_BOUNDS} whole years, on every path that writes settings. */
export function createKeptDataRetentionValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'customer_accounts',
    codes: [KEPT_DATA_RETENTION_YEARS_SETTING],
    async validate({ proposedValue }) {
      if (isRetentionYears(proposedValue)) return;
      throw localizableError(
        new HttpError(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          `The retention of kept data must be a whole number of years from ${min} to ${max}.`,
          [{ path: 'value', issue: `Expected an integer from ${min} to ${max}` }],
        ),
        { moduleId: 'customer_accounts', key: 'settingRefusals.keptDataRetentionYears', params: { min, max } },
      );
    },
  };
}
