import { Migration } from '@mikro-orm/migrations';

/**
 * Assigns every live category that is on **no** sales channel to the system-default channel
 * (issue #2680, #2871 review).
 *
 * Since 0.117.0 a channel with category assignments shows only the categories assigned to it, with
 * every ancestor assigned too. The create path and the bulk import have bound a new category to the
 * default channel (`bindToDefaultIfEmpty`) for a long time, but nothing bound the categories created
 * before that, so on an upgraded instance they are on no channel. Unbound, a default channel with
 * some assignments would hide every one of them, and a default channel with none would hide the
 * whole older tree the moment the first new root category is bound to it.
 *
 * **The rule is `bindToDefaultIfEmpty`'s**, applied set-based: a category on no channel joins the
 * default; a category on any other channel stays exactly where it is, because that was somebody's
 * choice. A governed default binds nothing in that method, but no governor governs categories
 * (the one governor, `product_visibility_rules`, governs `product`), so every such category binds.
 * Deleted categories are left alone. The rows carry no audit entry: a migration has no actor, and
 * the bridge rows are this module's own (`sales_channel_categories`, created by
 * `Migration20260912T094623CatalogSalesChannelCategories`); `sales_channels` is only read.
 *
 * **Idempotent and safe on any database**: a fresh one has no categories, a second run finds none
 * on no channel, and a database with no system-default channel inserts nothing (`join` on an empty
 * set) — the reconciler creates one at boot, and the create path binds from then on.
 *
 * **`down()` is deliberately empty**: the rows this inserted cannot be told apart from rows the
 * create path or an operator wrote since, and removing an assignment the operator relies on would
 * hide the category.
 */
export class Migration20261222T201644CatalogCategoryDefaultChannelBackfill extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      insert into "sales_channel_categories" ("sales_channel_id", "category_id")
      select d."id", c."id"
        from "categories" c
        join "sales_channels" d on d."system_default"
       where c."deleted_at" is null
         and not exists (select 1 from "sales_channel_categories" m where m."category_id" = c."id")
      on conflict ("sales_channel_id", "category_id") do nothing;
    `);
  }

  override async down(): Promise<void> {
    // Deliberately empty — see the class comment.
  }
}
