import { Migration } from '@mikro-orm/migrations';

/**
 * Whose stock a variant uses — issue #3558.
 *
 * `inventory_per_variant_products` names the products that count stock per variant; a product
 * without a row shares its own stock among its variants. A product that has any variant row in
 * `stock_levels` today is counted per variant today, so it is entered here and nothing new becomes
 * sellable by the upgrade. That includes a row that only a reservation created: nothing recorded
 * tells it from one an operator set to 0. No foreign key: `product_id` is `catalog`'s, as it is in
 * `stock_levels`.
 *
 * `stock_allocations.stock_level_id` is the row the pieces were reserved on. It stays null on the
 * reservations made so far, which were reserved on the row of their order line's own product,
 * variant and warehouse; the release falls back to that. `on delete set null` for the same reason.
 *
 * `stock_levels.retired_at` marks the row of a deleted variant, which counts in no total. The rows
 * of the variants deleted so far are marked here; `catalog` is a declared dependency, and its table
 * is only read.
 */
export class Migration20261227T170500InventorySharedVariantStock extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "inventory_per_variant_products" (
        "product_id" uuid not null,
        "created_at" timestamptz not null default now(),
        constraint "inventory_per_variant_products_pkey" primary key ("product_id")
      );
    `);
    this.addSql(`
      insert into "inventory_per_variant_products" ("product_id")
      select distinct "product_id" from "stock_levels" where "variant_id" is not null
      on conflict do nothing;
    `);

    this.addSql(`alter table "stock_levels" add column if not exists "retired_at" timestamptz null;`);
    this.addSql(`
      update "stock_levels" set "retired_at" = now()
       where "variant_id" is not null and "retired_at" is null
         and not exists (select 1 from "product_variants" pv where pv."id" = "stock_levels"."variant_id");
    `);

    this.addSql(`alter table "stock_allocations" add column if not exists "stock_level_id" uuid null;`);
    this.addSql(`alter table "stock_allocations" add column if not exists "variant_id" uuid null;`);
    this.addSql(`alter table "stock_allocations" drop constraint if exists "stock_allocations_stock_level_id_foreign";`);
    this.addSql(`
      alter table "stock_allocations" add constraint "stock_allocations_stock_level_id_foreign"
        foreign key ("stock_level_id") references "stock_levels" ("id")
        on update cascade on delete set null;
    `);
    this.addSql(`
      create index if not exists "stock_allocations_stock_level_id_index"
        on "stock_allocations" ("stock_level_id");
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "stock_allocations" drop constraint if exists "stock_allocations_stock_level_id_foreign";`);
    this.addSql(`drop index if exists "stock_allocations_stock_level_id_index";`);
    this.addSql(`alter table "stock_allocations" drop column if exists "variant_id";`);
    this.addSql(`alter table "stock_allocations" drop column if exists "stock_level_id";`);
    this.addSql(`alter table "stock_levels" drop column if exists "retired_at";`);
    this.addSql(`drop table if exists "inventory_per_variant_products";`);
  }
}
