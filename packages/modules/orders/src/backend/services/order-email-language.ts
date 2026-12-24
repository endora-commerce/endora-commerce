import type { EntityManager } from '@mikro-orm/postgresql';
import { SalesChannel } from '@endora-commerce/platform/kernel';

/**
 * The language of the buyer's e-mails about an order: the default language of
 * the order's sales channel. The one place this is decided: the order
 * confirmation and the other order e-mails ask it here, and other modules
 * through `orderEmailLanguagePort` (issue #3109).
 */
export async function orderEmailLanguage(
  em: EntityManager,
  order: { readonly salesChannelId: string },
): Promise<string> {
  const channel = await em.findOne(SalesChannel, { id: order.salesChannelId });
  return channel?.defaultLanguage ?? 'en-US';
}
