import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import { INVENTORY_SETTING_CODES } from '../../manifest.js';

/**
 * `inventory.allow_negative_stock` of a channel. A value that cannot be read is `false`, so nothing
 * promises an order below zero that the placement would refuse.
 */
export async function readAllowNegativeStock(settings: SettingsReadPort, channelId: string): Promise<boolean> {
  try {
    return await settings.get(INVENTORY_SETTING_CODES.ALLOW_NEGATIVE_STOCK, channelId, z.boolean());
  } catch (err) {
    rethrowIfModuleDisabled(err);
    return false;
  }
}
