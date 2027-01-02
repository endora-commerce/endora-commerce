import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3489 — `product_feeds.next_run_at` goes.
 *
 * It held a copy of the queue's answer. Since issue #3488 the next run is computed from the
 * schedule when a feed is read (`nextRunOf`), so nothing reads or writes the column. It stayed
 * for one release, so that an installation could go back to 0.117.0, whose entity maps it.
 *
 * `down()` puts the column back empty. Nothing is lost: 0.117.0 fills it when it starts and when
 * a feed is saved.
 */
export class Migration20270101T132707ProductFeedsNextRunAtDropped extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "product_feeds" drop column if exists "next_run_at";`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "product_feeds" add column if not exists "next_run_at" timestamptz null;`);
  }
}
