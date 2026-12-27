import { Migration } from '@mikro-orm/migrations';

/**
 * The two audience filters of a campaign (`NewsletterCampaign.audienceByChannel`,
 * `.audienceByLanguage`) and why a campaign was not sent (`.failureReason`), for
 * issue #3176. Both filters are off for every campaign that exists, so a
 * scheduled one goes to whom it would have gone to.
 *
 * The index serves the channel filter: the active marketing consents of one
 * channel, by subscriber.
 */
export class Migration20261227T210000NewsletterCampaignAudienceFilters extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "newsletter_campaigns"
         add column "audience_by_channel" boolean not null default false,
         add column "audience_by_language" boolean not null default false,
         add column "failure_reason" varchar(32) null;`,
    );
    this.addSql(
      `create index "newsletter_subscriber_consents_channel_marketing_idx"
         on "newsletter_subscriber_consents" ("sales_channel_id", "subscriber_id")
         where "withdrawn_at" is null and "type" = 'marketing';`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index "newsletter_subscriber_consents_channel_marketing_idx";`);
    this.addSql(
      `alter table "newsletter_campaigns"
         drop column "failure_reason",
         drop column "audience_by_language",
         drop column "audience_by_channel";`,
    );
  }
}
