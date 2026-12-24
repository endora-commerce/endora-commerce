import { pickStorefrontAddress, storefrontOriginOf } from '@endora-commerce/contracts';
import { SettingNotRegistered, SettingOutOfScopeForChannel, SettingValueShapeMismatch } from '@endora-commerce/platform/kernel';

/**
 * The origin of a sales channel's storefront, for the links the admin opens: the channel's own
 * `sales_channels.storefront_url`, else the instance-wide `STOREFRONT_BASE_URL`. `null` when neither
 * is configured, or the address cannot be linked to — the development fallback is nobody's shop.
 */
export async function configuredStorefrontOrigin(readSetting: () => Promise<string>, env: string | undefined): Promise<string | null> {
  let setting: string | null = null;
  try {
    setting = await readSetting();
  } catch (error) {
    // "Not configured here", and no other failure. A stored value of the wrong type is one too: it
    // costs the link, where throwing would leave the editor without any channel to choose.
    const unconfigured =
      error instanceof SettingNotRegistered || error instanceof SettingOutOfScopeForChannel || error instanceof SettingValueShapeMismatch;
    if (!unconfigured) throw error;
  }
  const address = pickStorefrontAddress({ setting, env });
  return address.source === 'fallback' ? null : storefrontOriginOf(address.url);
}
