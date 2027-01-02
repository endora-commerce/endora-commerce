import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3964 — a stock settlement keeps its progress on its own row, so that the screen, which reads
 * it every few seconds while it is prepared or applied, counts no items:
 *
 *   - `items_total`, the items the preview recorded, and `items_done`, `items_changed` and
 *     `items_skipped`, the items an apply batch took out of `pending`, by the state it left them in;
 *   - `last_progress_at`, when a step last moved, for the screen to say that nothing has been
 *     written for a while.
 *
 * Existing settlements are counted once, here, from their items; their `last_progress_at` stays
 * `null` until they move. A finished preview also gets its reasons counted into `totals.reasons`.
 */
export class Migration20270101T151126OrdersStockSettlementProgress extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "order_stock_settlements"
         add column if not exists "items_total" integer not null default 0,
         add column if not exists "items_done" integer not null default 0,
         add column if not exists "items_changed" integer not null default 0,
         add column if not exists "items_skipped" integer not null default 0,
         add column if not exists "last_progress_at" timestamptz null;`,
    );
    this.addSql(
      `update "order_stock_settlements" s set
         "items_total" = c."total", "items_done" = c."done", "items_changed" = c."changed", "items_skipped" = c."skipped"
        from (
          select "settlement_id",
                 count(*)::int as "total",
                 (count(*) filter (where "state" = 'done'))::int as "done",
                 (count(*) filter (where "state" = 'changed_since_preview'))::int as "changed",
                 (count(*) filter (where "state" = 'skipped'))::int as "skipped"
            from "order_stock_settlement_items" group by "settlement_id"
        ) c
       where c."settlement_id" = s."id";`,
    );
    this.addSql(
      `update "order_stock_settlements" s set
         "totals" = s."totals"::jsonb || jsonb_build_object('reasons', coalesce((
           select jsonb_agg(jsonb_build_object('reason', r."reason", 'allocations', r."allocations") order by r."reason")
             from (select "reason", count(*)::int as "allocations" from "order_stock_settlement_items"
                    where "settlement_id" = s."id" group by "reason") r
         ), '[]'::jsonb))
       where s."status" <> 'previewing' and s."totals"::jsonb ? 'byOutcome';`,
    );
  }

  /** Drops the columns and the counted reasons: a read counts them from the items again. */
  override async down(): Promise<void> {
    this.addSql(`update "order_stock_settlements" set "totals" = "totals"::jsonb - 'reasons';`);
    this.addSql(
      `alter table "order_stock_settlements"
         drop column if exists "items_total",
         drop column if exists "items_done",
         drop column if exists "items_changed",
         drop column if exists "items_skipped",
         drop column if exists "last_progress_at";`,
    );
  }
}
