import { Migration } from '@mikro-orm/migrations';

/**
 * Saved views on the admin price-book list (issue #408, the rules of
 * `specs/147-saved-views/`) — one row per named preset of the list's filters,
 * owned by an admin user and optionally shared with every admin who may read
 * price books.
 *
 * No foreign key to `admin_users`: a view outlives its owner's access and its
 * owner, as every other list's views do. There is no `sort` and no
 * `visible_columns`: the list has neither a choice of order nor a column
 * picker.
 *
 * The unique expression index is the duplicate-name rule held by the schema:
 * one owner has no two views whose names share `lower(name)`. Names are stored
 * trimmed by the service, so `lower(name)` is the same key the service probes
 * with `lower(btrim(name))`. The index leads with the owner, so it also serves
 * the owner lookup and no separate owner index is created.
 */
export class Migration20261226T191500PriceListsPriceBookListSavedViews extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "price_book_list_saved_views" (
        "id" uuid not null,
        "owner_admin_user_id" uuid not null,
        "name" varchar(160) not null,
        "shared" boolean not null default false,
        "filters" jsonb not null default '{}'::jsonb,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "price_book_list_saved_views_pkey" primary key ("id"),
        constraint "price_book_list_saved_views_filters_size_check" check (octet_length("filters"::text) <= 8192)
      );
    `);
    this.addSql(
      `create unique index "price_book_list_saved_views_owner_name_key_uq" on "price_book_list_saved_views" ("owner_admin_user_id", lower("name"));`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "price_book_list_saved_views";`);
  }
}
