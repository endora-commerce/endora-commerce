import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3488 — `product_feeds.next_run_at` was a copy of the queue's answer,
 * taken at a start and at a save, so after a scheduled run it named a time that
 * had passed. The next run is computed when a feed is read now, and nothing
 * reads or writes the copy.
 */
export class Migration20261227T033958ProductFeedsNextRunDropped extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "product_feeds" drop column if exists "next_run_at";`);
  }

  override async down(): Promise<void> {
    // Empty until the older release starts: it fills the copy at every start.
    this.addSql(`alter table "product_feeds" add column if not exists "next_run_at" timestamptz null;`);
  }
}
