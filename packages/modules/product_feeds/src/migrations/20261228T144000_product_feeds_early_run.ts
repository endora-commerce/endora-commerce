import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #439 — a feed can run before its schedule when a product in it starts or
 * stops being sellable.
 *
 * `early_run_on_change` is the operator's switch, off for every feed that exists.
 * The other three are the module's own notes: the first and the last change that
 * no run has picked up yet, and when the last early run was started.
 *
 * Every column is nullable or has a constant default, so no row is rewritten.
 */
export class Migration20261228T144000ProductFeedsEarlyRun extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "product_feeds"
      add column "early_run_on_change" boolean not null default false,
      add column "change_waiting_since" timestamptz null,
      add column "change_last_at" timestamptz null,
      add column "early_run_started_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "product_feeds"
      drop column "early_run_started_at",
      drop column "change_last_at",
      drop column "change_waiting_since",
      drop column "early_run_on_change";`);
  }
}
