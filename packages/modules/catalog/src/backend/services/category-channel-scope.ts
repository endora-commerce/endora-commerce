import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { ListingCondition } from './product-availability.sql.js';

/** How deep the upward walk goes before it calls a chain a cycle (as `category-storefront-paths.ts`). */
const MAX_ANCESTRY = 1_000;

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
 */
export function categoriesShownInChannel(
  membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
  channelId: string,
): ListingCondition {
  const assigned = membership.entityIdsInChannelSubquery(channelId, 'category');
  return {
    // The chain starts at the category itself, so "it and every ancestor" is one question: is any
    // link of it unassigned? `union` (not `union all`) ends a parent cycle at its first repeat.
    sql: (alias) => `(not exists (${assigned.sql}) or not exists (
      with recursive "shown_chain" ("id", "parent", "depth") as (
        select s."id", s."parent_category_id", 0 from "categories" s where s."id" = ${alias}."id"
        union
        select p."id", p."parent_category_id", sc."depth" + 1 from "shown_chain" sc
          join "categories" p on p."id" = sc."parent"
         where sc."depth" < ${MAX_ANCESTRY}
      )
      select 1 from "shown_chain" sc where sc."id" not in (${assigned.sql})
    ))`,
    params: [...assigned.params, ...assigned.params],
  };
}
