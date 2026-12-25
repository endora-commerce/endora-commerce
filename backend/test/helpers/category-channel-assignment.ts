import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Keeps categories a fixture seeds directly visible on the harness's channels (issue #2680).
 *
 * A channel with at least one category assignment shows only the categories assigned to it, with
 * every ancestor assigned too. `seed-catalog.ts` assigns its categories to `pl_retail` and
 * `pl_b2b_vip`, which is what an operator's catalogue looks like, so both harness channels show
 * only their assigned categories. A category created through the admin is bound to a channel by
 * the create path; one a fixture writes with `em.create` or a raw insert is bound to none, and
 * would be hidden on those channels — a fixture defect wearing the shape of the rule.
 *
 * This assigns `categoryIds` to every channel that already has category assignments, and to no
 * other: a channel with none shows every category already, and assigning it one would turn it
 * into a restricted channel the fixture never asked for.
 */
export async function assignCategoriesToRestrictedChannels(
  em: EntityManager,
  categoryIds: readonly string[],
): Promise<void> {
  if (categoryIds.length === 0) return;
  await em.getConnection().execute(
    `insert into sales_channel_categories (sales_channel_id, category_id)
     select sc.id, c.id
       from sales_channels sc
       cross join unnest(?::uuid[]) as c(id)
      where exists (select 1 from sales_channel_categories m where m.sales_channel_id = sc.id)
     on conflict do nothing`,
    [`{${categoryIds.join(',')}}`],
  );
}
