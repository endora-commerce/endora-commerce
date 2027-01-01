import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3841 — the sold pieces of an order leave the stock when the order is sent.
 *
 * `stock_allocations.consumed_at` records that an allocation ended because its pieces left the
 * warehouse rather than because the order was cancelled. Consuming stamps `released_at` with the
 * same instant: every reader of "still reserved" filters on `released_at is null`, and a consumed
 * allocation no longer holds `reserved`. `stock_allocations_consumed_at_check` holds that pairing,
 * so a consumed allocation can never be read as still reserved.
 *
 * `stock_sync_sources` is the registry of which source system has completed a full stock
 * synchronisation of which warehouse. An allocation of an order that system confirmed (`synced`)
 * is left to that system's next run in that warehouse, and is not consumed at sending. Runs are
 * deleted by retention; this registry is not. It is seeded from the completed runs that survive,
 * which keep the newest completed run of each warehouse (FR-025), so a system still in use is
 * known from the start. A warehouse that is deleted takes its rows with it.
 *
 * Own tables only (`module-migrations.md` item 4a). Idempotent.
 */
export class Migration20261229T214526InventoryStockConsumption extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "stock_allocations" add column if not exists "consumed_at" timestamptz null;');
    this.addSql('alter table "stock_allocations" drop constraint if exists "stock_allocations_consumed_at_check";');
    this.addSql(`
      alter table "stock_allocations" add constraint "stock_allocations_consumed_at_check"
        check ("consumed_at" is null or ("released_at" is not null and "released_at" = "consumed_at"));
    `);

    this.addSql(`
      create table if not exists "stock_sync_sources" (
        "source_system" text not null,
        "warehouse_id" uuid not null,
        "first_completed_at" timestamptz not null,
        "last_completed_at" timestamptz not null,
        constraint "stock_sync_sources_pkey" primary key ("source_system", "warehouse_id"),
        constraint "stock_sync_sources_warehouse_id_foreign"
          foreign key ("warehouse_id") references "warehouses" ("id")
          on update cascade on delete cascade
      );
    `);
    this.addSql(`
      insert into "stock_sync_sources" ("source_system", "warehouse_id", "first_completed_at", "last_completed_at")
      select "source_system", "warehouse_id", min("completed_at"), max("completed_at")
        from "stock_syncs"
       where "status" = 'completed' and "source_system" is not null and "completed_at" is not null
       group by "source_system", "warehouse_id"
      on conflict ("source_system", "warehouse_id") do nothing;
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "stock_sync_sources";');
    this.addSql('alter table "stock_allocations" drop constraint if exists "stock_allocations_consumed_at_check";');
    this.addSql('alter table "stock_allocations" drop column if exists "consumed_at";');
  }
}
