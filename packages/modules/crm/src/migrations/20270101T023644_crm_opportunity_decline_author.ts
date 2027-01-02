import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3915 — who gave a decline reason that the status history copied from a quote. The erasure
 * asks the quote once and keeps the answer here until the reason is erased, so its daily run reads
 * two small indexes instead of every decline.
 */
export class Migration20270101T023644CrmOpportunityDeclineAuthor extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "crm_opportunity_status_history" add column "reason_author_account_id" uuid null, add column "reason_author_checked" boolean not null default false;`,
    );
    this.addSql(
      `create index "crm_opportunity_status_history_reason_author_index" on "crm_opportunity_status_history" ("reason_author_account_id", "id") where "reason_author_account_id" is not null;`,
    );
    this.addSql(
      `create index "crm_opportunity_status_history_reason_unchecked_index" on "crm_opportunity_status_history" ("id") where "cause" = 'quote_trigger' and "reason" is not null and not "reason_author_checked";`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index "crm_opportunity_status_history_reason_unchecked_index";`);
    this.addSql(`drop index "crm_opportunity_status_history_reason_author_index";`);
    this.addSql(
      `alter table "crm_opportunity_status_history" drop column "reason_author_checked", drop column "reason_author_account_id";`,
    );
  }
}
