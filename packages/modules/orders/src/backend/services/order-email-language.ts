import type { EntityManager } from '@mikro-orm/postgresql';
import { accountMessageLanguage } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';

/**
 * The language of the messages about an order (issue #3346): the one the order was
 * placed in, which its products' and methods' names are stored in. An order placed
 * before that was recorded gets the buyer's account language when its channel offers
 * it, else the channel's default. The one place this is decided: this module's
 * e-mails ask it here, and other modules through `orderEmailLanguagePort` (issue #3109).
 *
 * `buyerLanguage` — the `preferredLanguage` of the account that placed the order.
 */
export async function orderEmailLanguage(
  em: EntityManager,
  order: { readonly salesChannelId: string; readonly language?: string | null },
  buyerLanguage: string | null | undefined,
): Promise<string> {
  if (order.language) return order.language;
  return accountMessageLanguage(await em.findOne(SalesChannel, { id: order.salesChannelId }), buyerLanguage);
}
