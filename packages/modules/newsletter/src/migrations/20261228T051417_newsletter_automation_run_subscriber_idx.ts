import { Migration } from '@mikro-orm/migrations';

/**
 * The runs of one subscriber, and whether they were in an automation (issue
 * #3590): asked before every sign-up. It serves the cancelling of a
 * subscriber's runs and the foreign key to the subscriber as well.
 */
export class Migration20261228T051417NewsletterAutomationRunSubscriberIdx extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create index "nar_subscriber_automation_idx" on "newsletter_automation_runs" ("subscriber_id", "automation_id");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index "nar_subscriber_automation_idx";`);
  }
}
