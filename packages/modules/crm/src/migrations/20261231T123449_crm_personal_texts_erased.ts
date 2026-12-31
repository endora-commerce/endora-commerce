import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3914 — by which version of the rules the texts about an anonymised person were removed
 * from an Opportunity of their personal Organization. `null` is "not yet": the daily pass takes up
 * every such Opportunity, so the ones that are older than the column need no backfill.
 */
export class Migration20261231T123449CrmPersonalTextsErased extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "crm_opportunities" add column "personal_texts_erased_version" integer null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "crm_opportunities" drop column "personal_texts_erased_version";`);
  }
}
