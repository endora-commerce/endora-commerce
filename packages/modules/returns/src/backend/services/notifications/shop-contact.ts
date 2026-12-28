import type { SettingsReadPort } from '@endora-commerce/platform/kernel';

/**
 * How a customer reaches the shop, for the e-mails that ask them to (issue #905): the customer
 * service address, or the main one, and the telephone number, as the shop's settings hold them for
 * the channel. `''` when none is set: an e-mail goes out either way.
 */
export function createShopContactReader(settings: Pick<SettingsReadPort, 'getMany'>): (salesChannelId: string) => Promise<string> {
  return async (salesChannelId) => {
    const values = await settings.getMany(['shop.support_email', 'shop.contact_email', 'shop.phone'], salesChannelId);
    const text = (code: string): string => {
      const read = values.get(code);
      return read?.ok && typeof read.value === 'string' ? read.value.trim() : '';
    };
    return [text('shop.support_email') || text('shop.contact_email'), text('shop.phone')].filter((part) => part !== '').join(', ');
  };
}
