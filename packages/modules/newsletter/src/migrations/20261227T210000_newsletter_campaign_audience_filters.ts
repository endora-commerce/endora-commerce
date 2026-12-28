import { Migration } from '@mikro-orm/migrations';

/**
 * The two audience filters of a campaign (`NewsletterCampaign.audienceByChannel`,
 * `.audienceByLanguage`) and why a campaign was not sent (`.failureReason`), for
 * issue #3176. Both filters are off for every campaign that exists.
 *
 * The index holds all that the audience asks of the consents: the channels of
 * each subscriber's active marketing consents, in the order they are grouped.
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
      `create index "newsletter_subscriber_consents_marketing_channel_idx"
         on "newsletter_subscriber_consents" ("subscriber_id", "sales_channel_id")
         where "withdrawn_at" is null and "type" = 'marketing';`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index "newsletter_subscriber_consents_marketing_channel_idx";`);
    this.addSql(
      `alter table "newsletter_campaigns"
         drop column "failure_reason",
         drop column "audience_by_language",
         drop column "audience_by_channel";`,
    );
  }
}
