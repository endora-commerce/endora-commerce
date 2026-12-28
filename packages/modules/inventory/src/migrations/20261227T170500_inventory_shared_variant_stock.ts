import { Migration } from '@mikro-orm/migrations';

/**
 * Whose stock a variant uses — issue #3558.
 *
 * `inventory_per_variant_products` names the products that count stock per variant; a product
 * without a row shares its own stock among its variants. A product that has a variant row in
 * `stock_levels` today is counted per variant today, so it is entered here, unless **every** such
 * row was made by a reservation ({@link MADE_BY_A_RESERVATION}): nobody ever counted its variants.
 * Any doubt keeps it per variant. No foreign key: `product_id` is `catalog`'s, as it is in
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

/** The first migration written after stock files began to leave an audit entry; no release has one without the other. */
const FILES_AUDITED_SINCE = 'Migration20260818T081243InventoryStockAllocationOrderItemFk';

/**
 * Proof that a backorder opened the variant row `sl`, and that nobody wrote a quantity for it:
 *
 * - it was created after {@link FILES_AUDITED_SINCE} ran here. Until 2026-08-17 a stock file could set
 *   a variant and left no audit entry, so the log says nothing about an older row. Every later release
 *   records both ways a variant's quantity can change: the adjustment and the stock file. (The
 *   warehouse file, `stock_level.bulk_import`, and the synchronisation never wrote a variant's row);
 * - its quantity is 0;
 * - a reservation of an order line with the same product, variant and warehouse was created with it;
 * - no adjustment since then can have been of this row. Entries before this release name the product
 *   and the warehouse but no variant, so one that wrote 0 there may have been. One that wrote more
 *   was of the product: had it been of this row, a later one wrote the 0 it has now;
 * - no stock file since then wrote to the warehouse; its entry names no rows. One without a warehouse counts for all.
 */
const MADE_BY_A_RESERVATION = `
  sl."on_hand" = 0
  and sl."created_at" > (select min(m."executed_at") from "mikro_orm_migrations" m where m."name" = '${FILES_AUDITED_SINCE}')
  and exists (
    select 1 from "stock_allocations" a join "order_items" oi on oi."id" = a."order_item_id"
     where oi."product_id" = sl."product_id" and oi."variant_id" = sl."variant_id" and a."warehouse_id" = sl."warehouse_id"
       and a."created_at" between sl."created_at" - interval '2 seconds' and sl."created_at" + interval '2 seconds')
  and not exists (
    select 1 from "audit_log_entries" e
     where e."action" = 'stock_level.adjust' and e."object_id" = sl."product_id" || ':' || sl."warehouse_id"
       and e."acted_at" >= sl."created_at" - interval '2 seconds'
       and coalesce(e."state_after"::jsonb->>'onHand', '0') = '0')
  and not exists (
    select 1 from "last_files" f
     where (f."warehouse_id" is null or f."warehouse_id" = sl."warehouse_id"::text)
       and f."acted_at" >= sl."created_at" - interval '2 seconds')`;

/**
 * The products that count stock per variant from this release on. `is not true`: what cannot be told is no
 * proof. The last stock file of each warehouse is read once: a shop may have sent one every hour.
 */
const PER_VARIANT = `
  with "last_files" as materialized (
    select w."id" as "warehouse_id", max(e."acted_at") as "acted_at"
      from "audit_log_entries" e
      left join lateral jsonb_array_elements_text(e."state_after"::jsonb->'warehouseIds') as w("id") on true
     where e."action" = 'inventory.stock_levels.import' group by 1)
  select distinct sl."product_id" from "stock_levels" sl
   where sl."variant_id" is not null and (${MADE_BY_A_RESERVATION}) is not true`;

export class Migration20261227T170500InventorySharedVariantStock extends Migration {
  override async up(): Promise<void> {
    const [left] = (await this.execute(`
      select count(distinct own."product_id")::int as "n" from "stock_levels" own
        join "products" p on p."id" = own."product_id" and p."deleted_at" is null
       where own."variant_id" is null and own."on_hand" > 0 and own."product_id" in (${PER_VARIANT});`)) as Array<{ n: number }>;
    if (left && left.n > 0) {
      console.warn(
        `[inventory] ${left.n} product(s) count stock per variant and have a quantity of their own, which is no ` +
          'longer for sale. The upgrade note of this release has the query that lists them and says what to do.',
      );
    }

    this.addSql(`
      create table if not exists "inventory_per_variant_products" (
        "product_id" uuid not null,
        "created_at" timestamptz not null default now(),
        constraint "inventory_per_variant_products_pkey" primary key ("product_id")
      );
    `);
    this.addSql(`
      insert into "inventory_per_variant_products" ("product_id")
      ${PER_VARIANT}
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
