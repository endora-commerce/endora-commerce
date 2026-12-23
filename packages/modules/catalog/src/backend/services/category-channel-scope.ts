import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { ListingCondition } from './product-availability.sql.js';

/**
 * The ids of the **live** categories assigned to a sales channel, as a subquery for a caller's own
 * statement. Deleting a category soft-deletes it and leaves its rows in `sales_channel_categories`;
 * such a row is no assignment (owner ruling on PR #2921): it counts neither towards "the channel
 * has assignments" nor in the walk below, nor in the admin's assigned-category count. Executes
 * nothing; `?` in `sql` binds `params` in order.
 */
export function liveAssignedCategories(
  membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
  channelId: string,
): { sql: string; params: string[] } {
  const assigned = membership.entityIdsInChannelSubquery(channelId, 'category');
  return {
    sql: `select c."id" from "categories" c where c."deleted_at" is null and c."id" in (${assigned.sql})`,
    params: [...assigned.params],
  };
}

/**
 * Which categories a sales channel shows (ruling on issue #2680): on a channel with live category
 * assignments ({@link liveAssignedCategories}), a category that is assigned **and whose every
 * ancestor is assigned** — an assigned child under an unassigned parent is hidden, not promoted —
 * and **every** category on a channel that has no live assignment. An assignment of a deleted
 * category does not count, so deleting a channel's last assigned category makes it show every
 * category again. Whether a channel has live assignments is asked by the statement itself, per
 * request; nothing is stored.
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
  const assigned = liveAssignedCategories(membership, channelId);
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
