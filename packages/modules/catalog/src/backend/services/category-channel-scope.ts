import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { ListingCondition } from './product-availability.sql.js';

/**
 * Which categories a sales channel shows (ruling on issue #2680): the ones assigned to it in
 * `sales_channel_categories` — and **every** category on a channel that has none assigned.
 *
 * The one statement of that rule. A reader that lists a channel's categories places it in its own
 * statement, so the storefront and the sitemap cannot disagree about it. It says nothing of
 * reachability, which the reader asks separately.
 */
export function categoriesShownInChannel(
  membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
  channelId: string,
): ListingCondition {
  const assigned = membership.entityIdsInChannelSubquery(channelId, 'category');
  return {
    sql: (alias) => `(${alias}."id" in (${assigned.sql}) or not exists (${assigned.sql}))`,
    params: [...assigned.params, ...assigned.params],
  };
}
