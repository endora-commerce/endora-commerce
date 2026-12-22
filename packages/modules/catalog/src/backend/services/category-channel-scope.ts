import type { EntityManager } from '@mikro-orm/postgresql';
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

/**
 * The ids among `categoryIds` the channel shows, by {@link categoriesShownInChannel}'s rule — what
 * `catalogCategoryReadPort.reachableStorefrontPaths` narrows to with `memberOnly` (spec 220 T010a: a
 * canonical override's target category is reachable exactly where the storefront shows it). One
 * statement; reachability is not asked here.
 */
export async function categoryIdsShownInChannel(
  em: EntityManager,
  membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
  channelId: string,
  categoryIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(categoryIds)];
  if (ids.length === 0) return [];
  const shown = categoriesShownInChannel(membership, channelId);
  const rows = await em.execute<Array<{ id: string }>>(
    `select c."id"::text as "id" from "categories" c where c."id" = any(array[?]::uuid[]) and ${shown.sql('c')}`,
    [ids, ...shown.params],
  );
  return rows.map((row) => row.id);
}
