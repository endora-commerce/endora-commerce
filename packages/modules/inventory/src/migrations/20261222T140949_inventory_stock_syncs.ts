import { Migration } from '@mikro-orm/migrations';

/**
 * Full stock synchronisation pushed by an ERP — `specs/219-erp-stock-sync/`.
 *
 * `stock_syncs` holds one row per synchronisation session of one warehouse: its
 * status, the instant the ERP read its stock, and — once the session has ended —
 * what it received and changed (FR-021, FR-025). `stock_sync_items` stages the
 * `(sku, quantity)` lines of an open session until it is completed, superseded
 * or expired, when they are deleted; nothing reads them afterwards.
 *
 * `stock_syncs_one_open_per_warehouse` is the structural half of FR-008: a start
 * supersedes the open session of its warehouse under a lock on the warehouse row,
 * and the partial unique index refuses a second open session even if a writer
 * ever skipped that lock.
 *
 * Both tables are platform-wide (`@GlobalEntity`): a warehouse is not owned by an
 * organization, and the only caller is an unbound API key in the system context.
 *
 * `warehouse_id` cascades: a warehouse that can be deleted holds no stock, and
 * its synchronisation history goes with it.
 */
export class Migration20261222T140949InventoryStockSyncs extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "stock_syncs" (
        "id" uuid not null,
        "warehouse_id" uuid not null,
        "status" text not null,
        "snapshot_at" timestamptz not null,
        "source_system" text null,
        "api_key_id" uuid null,
        "started_at" timestamptz not null,
        "expires_at" timestamptz not null,
        "finished_at" timestamptz null,
        "completed_at" timestamptz null,
        "batch_count" integer null,
        "received_batches" jsonb not null default '[]',
        "received_count" integer not null default 0,
        "recognised_count" integer not null default 0,
        "unknown_count" integer not null default 0,
        "changed_count" integer not null default 0,
        "zeroed_count" integer not null default 0,
        "released_allocations_count" integer not null default 0,
        "unknown_skus" jsonb not null default '[]',
        constraint "stock_syncs_pkey" primary key ("id"),
        constraint "stock_syncs_status_check"
          check ("status" in ('open', 'completed', 'superseded', 'expired')),
        constraint "stock_syncs_warehouse_id_foreign"
          foreign key ("warehouse_id") references "warehouses" ("id")
          on update cascade on delete cascade
      );
    `);
    this.addSql(`
      create index if not exists "stock_syncs_warehouse_status_index"
        on "stock_syncs" ("warehouse_id", "status");
    `);
    this.addSql(`
      create unique index if not exists "stock_syncs_one_open_per_warehouse"
        on "stock_syncs" ("warehouse_id") where "status" = 'open';
    `);

    this.addSql(`
      create table if not exists "stock_sync_items" (
        "id" uuid not null default gen_random_uuid(),
        "sync_id" uuid not null,
        "batch_number" integer not null,
        "sku" text not null,
        "quantity" integer not null,
        "product_id" uuid null,
        constraint "stock_sync_items_pkey" primary key ("id"),
        constraint "stock_sync_items_sync_id_foreign"
          foreign key ("sync_id") references "stock_syncs" ("id")
          on update cascade on delete cascade
      );
    `);
    this.addSql(`
      create unique index if not exists "stock_sync_items_sync_sku_unique"
        on "stock_sync_items" ("sync_id", "sku");
    `);
    this.addSql(`
      create index if not exists "stock_sync_items_sync_batch_index"
        on "stock_sync_items" ("sync_id", "batch_number");
    `);
    // The completion's anti-join: every level of the warehouse asks whether the
    // synchronisation named its product.
    this.addSql(`
      create index if not exists "stock_sync_items_sync_product_index"
        on "stock_sync_items" ("sync_id", "product_id");
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "stock_sync_items";`);
    this.addSql(`drop table if exists "stock_syncs";`);
  }
}
