import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3898 — settling the stock of orders sent without their pieces being taken off.
 *
 *  - `order_stock_settlements` is one settlement an operator prepared: its status, the instant its
 *    preview read the stock (`as_of`), who prepared it, and its totals as one jsonb document.
 *    `order_stock_settlements_one_open`, a unique partial index on a constant, lets at most one be
 *    open — previewing, previewed or applying — at a time. A preview is built in batches of orders,
 *    and `preview_cursor` is the last order a batch recorded: a preview that broke off resumes after
 *    it.
 *  - `order_stock_settlement_items` is one row per allocation the preview classified: the ids of the
 *    allocation, its order, order item, product, variant and warehouse, the pieces it holds, what
 *    settling does with it and why, where that stands, and the two `stock_levels` rows it takes from
 *    (`counted_level_id` for `on_hand`, `reserved_level_id` for `reserved`), and when the operator
 *    confirmed a listed one as a free (`confirmed_at`), with the reason it was listed for
 *    (`listed_reason`). It is both the stored
 *    preview and the progress an interrupted apply resumes from.
 *  - `order_stock_settlement_products` is what the apply changed per product, added to by each
 *    batch: pieces taken off on hand, reservations freed, and how much more can be ordered.
 *
 * Platform-wide, as the stock is: the rows name orders of many organizations and carry no tenant of
 * their own. No foreign key leaves this module's tables: the allocation, the product and the
 * warehouse and the stock rows are other modules', and an item keeps the order's id as a record of
 * what was settled.
 * The outcome, the reason and the state are closed sets held by check constraints, as the port
 * types them (`@endora-commerce/mod-inventory/ports`).
 *
 * Own tables only (`module-migrations.md` item 4a). Idempotent.
 */
export class Migration20261231T113117OrdersStockSettlements extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "order_stock_settlements" (
        "id" uuid not null,
        "status" text not null,
        "as_of" timestamptz not null,
        "created_by" uuid null,
        "totals" jsonb not null default '{}',
        "preview_cursor" uuid null,
        "started_at" timestamptz null,
        "finished_at" timestamptz null,
        "digest_sent_at" timestamptz null,
        "last_error" text null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        constraint "order_stock_settlements_pkey" primary key ("id"),
        constraint "order_stock_settlements_status_check"
          check ("status" in ('previewing', 'previewed', 'applying', 'finished', 'abandoned')),
        constraint "order_stock_settlements_last_error_check"
          check ("last_error" is null or char_length("last_error") <= 1000)
      );
    `);
    this.addSql(`
      create unique index if not exists "order_stock_settlements_one_open"
        on "order_stock_settlements" ((true))
        where "status" in ('previewing', 'previewed', 'applying');
    `);
    this.addSql(`
      create table if not exists "order_stock_settlement_items" (
        "id" uuid not null,
        "settlement_id" uuid not null,
        "allocation_id" uuid not null,
        "order_id" uuid not null,
        "order_item_id" uuid not null,
        "product_id" uuid not null,
        "variant_id" uuid null,
        "warehouse_id" uuid not null,
        "counted_level_id" uuid null,
        "reserved_level_id" uuid null,
        "units" integer not null,
        "outcome" text not null,
        "reason" text not null,
        "state" text not null default 'pending',
        "confirmed_at" timestamptz null,
        "listed_reason" text null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        constraint "order_stock_settlement_items_pkey" primary key ("id"),
        constraint "order_stock_settlement_items_settlement_allocation_unique" unique ("settlement_id", "allocation_id"),
        constraint "order_stock_settlement_items_units_check" check ("units" >= 0),
        constraint "order_stock_settlement_items_outcome_check"
          check ("outcome" in ('consume', 'free', 'left_to_run', 'listed')),
        constraint "order_stock_settlement_items_reason_check"
          check ("reason" in ('left_to_stock_run', 'counted_by_hand_after_sent', 'run_snapshot_after_sent',
                              'run_snapshot_before_sent', 'run_may_have_left_row', 'run_snapshot_in_sent_window', 'nothing_since_sent',
                              'history_before_audit', 'on_hand_short', 'operator_confirmed')),
        constraint "order_stock_settlement_items_state_check"
          check ("state" in ('pending', 'done', 'changed_since_preview', 'skipped')),
        constraint "order_stock_settlement_items_settlement_id_foreign"
          foreign key ("settlement_id") references "order_stock_settlements" ("id")
          on update cascade on delete cascade
      );
    `);
    this.addSql(`
      create index if not exists "order_stock_settlement_items_settlement_outcome_index"
        on "order_stock_settlement_items" ("settlement_id", "outcome");
    `);
    this.addSql(`
      create index if not exists "order_stock_settlement_items_order_id_index"
        on "order_stock_settlement_items" ("order_id");
    `);
    // The apply's next batch: the orders with items still pending, in order id order.
    this.addSql(`
      create index if not exists "order_stock_settlement_items_pending_index"
        on "order_stock_settlement_items" ("settlement_id", "order_id") where "state" = 'pending';
    `);
    this.addSql(`
      create table if not exists "order_stock_settlement_products" (
        "settlement_id" uuid not null,
        "product_id" uuid not null,
        "on_hand_taken" int not null default 0,
        "reserved_freed" int not null default 0,
        "orderable_added" int not null default 0,
        constraint "order_stock_settlement_products_pkey" primary key ("settlement_id", "product_id"),
        constraint "order_stock_settlement_products_settlement_id_foreign"
          foreign key ("settlement_id") references "order_stock_settlements" ("id")
          on update cascade on delete cascade
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "order_stock_settlement_products";');
    this.addSql('drop table if exists "order_stock_settlement_items";');
    this.addSql('drop table if exists "order_stock_settlements";');
  }
}
