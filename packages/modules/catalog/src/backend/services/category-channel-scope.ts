import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { ListingCondition } from './product-availability.sql.js';

/**
 * Which categories a sales channel shows (ruling on issue #2680): on a channel with category
 * assignments in `sales_channel_categories`, a category that is assigned **and whose every
 * ancestor is assigned** — an assigned child under an unassigned parent is hidden, not promoted —
 * and **every** category on a channel that has none assigned. Whether a channel has assignments
 * is asked by the statement itself, per request; nothing is stored.
 *
 * The one statement of that rule. A reader that lists a channel's categories places it in its own
 * statement, so the storefront and the sitemap cannot disagree about it. It says nothing of
 * reachability (live, active, every ancestor live and active), which the reader asks separately.
 * The bridge is read only through the kernel's accessor (Constitution XII).
 *
 * **`channelId` must name a channel.** An id that names none has no assignments, so the rule would
 * show it every category: a caller that takes a channel id from anywhere but the request's resolved
 * channel checks that it exists first (`CatalogCategoryReadService.servedOnChannel` does).
 *
 * **One walk down, not one walk up per category** (#2871 review): the shown set is the assigned
 * roots and, below them, every assigned child of a shown category — "it and every ancestor
 * assigned", read from the top. The walk does not depend on the row it filters, so Postgres runs it
 * once per statement (5 000 categories: ~7 ms for the whole tree, where a walk up from each row took
 * ~150–290 ms). Its rows are bare ids, so `union` drops a repeat and a parent cycle ends at its
 * first repeat; a cycle no root reaches is not shown at all.
 */
export function categoriesShownInChannel(
  membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
  channelId: string,
): ListingCondition {
  const assigned = membership.entityIdsInChannelSubquery(channelId, 'category');
  return {
    sql: (alias) => `(not exists (${assigned.sql}) or ${alias}."id" in (
      with recursive "shown_down" ("id") as (
        select r."id" from "categories" r where r."parent_category_id" is null and r."id" in (${assigned.sql})
        union
        select k."id" from "categories" k join "shown_down" s on k."parent_category_id" = s."id"
         where k."id" in (${assigned.sql})
      )
      select "id" from "shown_down"
    ))`,
    params: [...assigned.params, ...assigned.params, ...assigned.params],
  };
}
