import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3438 — the price surface keeps each product's type, so that a shop which shows gross prices
 * at several VAT rates can be sorted by them: the rate depends on the type.
 *
 * - `price_profile_prices.product_type`, and an index that reads one type of a profile in price order.
 * - `price_profiles.product_types_stored` — whether every served row has its type. Until then the
 *   order stays by net prices.
 *
 * Every built profile is marked, so the worker rebuilds it with the types. It keeps serving the rows it has
 * meanwhile.
 *
 * `alter table` takes the exclusive lock on both tables, and all pending migrations run in one
 * transaction, so it is held until the last of them commits. An older backend that still serves the
 * shop meanwhile waits with every listing sorted or filtered by price, and the price worker with its
 * writes. This migration takes 1.7 s of that with 50 000 products and 202 profiles (1.13 million rows),
 * nearly all of it the index.
 */
export class Migration20261227T140503PriceListsPriceSurfaceProductType extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "price_profile_prices" add column if not exists "product_type" varchar(16) null;`);
    this.addSql(`alter table "price_profiles" add column if not exists "product_types_stored" boolean not null default false;`);
    this.addSql(
      `create index if not exists "price_profile_prices_type_order_idx"
         on "price_profile_prices" ("profile_id", "generation", "product_type", "amount", "product_id");`,
    );
    this.addSql(`update "price_profiles" set "stale" = true, "marked_at" = clock_timestamp() where "state" = 'ready';`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "price_profile_prices_type_order_idx";`);
    this.addSql(`alter table "price_profiles" drop column if exists "product_types_stored";`);
    this.addSql(`alter table "price_profile_prices" drop column if exists "product_type";`);
  }
}
