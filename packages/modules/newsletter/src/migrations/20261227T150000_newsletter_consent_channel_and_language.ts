import { Migration } from '@mikro-orm/migrations';

/**
 * The sales channel a consent was given in
 * (`NewsletterSubscriberConsent.salesChannelId`) and the subscriber's language
 * (`NewsletterSubscriber.language`), for issue #3176.
 *
 * Nothing is backfilled. Neither was recorded so far: the subscriber's own
 * channel is that of the first sign-up only, and the language of a consent is
 * that of the text shown, which can be the fallback. `null` says so.
 *
 * No foreign key to the channel: the record keeps its id when the channel is
 * deleted, as it keeps its text.
 */
export class Migration20261227T150000NewsletterConsentChannelAndLanguage extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "newsletter_subscriber_consents" add column "sales_channel_id" uuid null;`);
    this.addSql(`alter table "newsletter_subscribers" add column "language" varchar(16) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "newsletter_subscribers" drop column "language";`);
    this.addSql(`alter table "newsletter_subscriber_consents" drop column "sales_channel_id";`);
  }
}
