import { configuredStorefrontAddress, storefrontLinkBaseOf } from '@endora-commerce/contracts';
import { moduleLogger, platformLogger } from './logging.js';
import { SettingNotRegistered, SettingOutOfScopeForChannel } from './settings/settings.service.js';

/**
 * Where a sales channel's shop is, for the links a module sends out (issue #3206): the channel's
 * `sales_channels.storefront_url`, else the instance's `STOREFRONT_BASE_URL`, by
 * `configuredStorefrontAddress`. One reader for every module, as `public-api-base-url.ts` is for the
 * API's address: five modules had their own copy and three more read the environment value alone.
 *
 * `readSetting` is the module's own read of the setting through `settingsReadPort`. An absent
 * `sales_channels`, or a setting that cannot be read for the channel, means "not configured here";
 * any other failure propagates.
 *
 * Only operator configuration is read, never anything a request carries, so no link or redirect built
 * on the answer can be pointed at a host the operator did not name.
 */
type ReadStorefrontSetting = (salesChannelId: string) => Promise<string | null>;

/**
 * The address of the channel's shop, or `null` when none is configured. `env` is
 * `STOREFRONT_BASE_URL` unless the caller names another value; `null` as the channel asks for that
 * value alone.
 */
export async function storefrontAddressFor(
  readSetting: ReadStorefrontSetting,
  salesChannelId: string | null,
  env: string | null | undefined = process.env['STOREFRONT_BASE_URL'],
): Promise<string | null> {
  let setting: string | null = null;
  if (salesChannelId) {
    try {
      setting = await readSetting(salesChannelId);
    } catch (error) {
      if (!(error instanceof SettingNotRegistered || error instanceof SettingOutOfScopeForChannel)) throw error;
    }
  }
  if (salesChannelId) reportUnusable(salesChannelId, setting?.trim() ?? '');
  return configuredStorefrontAddress({ setting, env });
}

/** The unusable value last reported for each channel, so a mailing logs it once and not per e-mail. */
const reported = new Map<string, string>();

function reportUnusable(salesChannelId: string, setting: string): void {
  if (setting === '' || storefrontLinkBaseOf(setting) !== null) {
    reported.delete(salesChannelId);
    return;
  }
  if (reported.get(salesChannelId) === setting) return;
  reported.set(salesChannelId, setting);
  // Never the value: it can hold credentials.
  moduleLogger('sales_channels', platformLogger()).warn(
    { salesChannelId, setting: 'sales_channels.storefront_url' },
    'the Storefront URL of this sales channel is not a usable http(s) address; links to its shop use STOREFRONT_BASE_URL',
  );
}

/**
 * {@link storefrontAddressFor} for a link that has to be there — a password reset, an invitation, a
 * redirect: `storefrontBaseUrl`, the platform's registration of that name, answers when the channel's
 * setting does not, down to the local development storefront it stands for when nothing is set.
 */
export function createStorefrontAddressResolver(
  readSetting: ReadStorefrontSetting,
  storefrontBaseUrl: string,
): (salesChannelId: string | null) => Promise<string> {
  return async (salesChannelId) =>
    (await storefrontAddressFor(readSetting, salesChannelId, storefrontBaseUrl)) ?? storefrontBaseUrl.trim().replace(/\/+$/, '');
}
