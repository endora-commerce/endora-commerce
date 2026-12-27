import { Migration } from '@mikro-orm/migrations';

/**
 * A campaign's send record is taken by one run at a time (issue #3471):
 * `claimed_until` says until when, and `claim_token` whose result is written.
 * A record that waits has neither.
 */
export class Migration20261227T012515NewsletterCampaignSendClaim extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "newsletter_send_records" add column "claim_token" uuid null, add column "claimed_until" timestamptz null;');
  }

  override async down(): Promise<void> {
    this.addSql('alter table "newsletter_send_records" drop column "claim_token", drop column "claimed_until";');
  }
}
