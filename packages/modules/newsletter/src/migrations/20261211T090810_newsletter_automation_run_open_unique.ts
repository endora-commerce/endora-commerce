import { Migration } from '@mikro-orm/migrations';

/**
 * Automation re-entry follows the automation's policy (issue #1897).
 *
 * The init migration's `nar_once_unique` refused a second run of a
 * subscriber in an automation whenever the first was not cancelled, whatever
 * the automation's `reentry_policy`, so `every_trigger` behaved as `once`.
 * The unique index now covers only an **open** run (`status = 'active'`): two
 * open runs of one subscriber in one automation are still refused under
 * either policy, which is what keeps a double trigger to one run, and a
 * subscriber who matches again after a completed run may start a new one.
 * `once` keeps refusing a running or completed run in
 * `NewsletterAutomationService.enrol()`.
 *
 * `down()` restores the old index, and fails on a database where an
 * `every_trigger` automation has already run a subscriber twice.
 */
export class Migration20261211T090810NewsletterAutomationRunOpenUnique extends Migration {
  override async up(): Promise<void> {
    this.addSql('drop index if exists "nar_once_unique";');
    this.addSql(
      `create unique index "nar_open_unique" on "newsletter_automation_runs" ("automation_id", "subscriber_id") where "status" = 'active';`,
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists "nar_open_unique";');
    this.addSql(
      `create unique index "nar_once_unique" on "newsletter_automation_runs" ("automation_id", "subscriber_id") where "status" <> 'cancelled';`,
    );
  }
}
