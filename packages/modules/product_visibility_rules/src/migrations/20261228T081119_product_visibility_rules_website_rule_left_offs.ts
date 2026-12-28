import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3495 — the products a website rule could not add to its sales channel, with the URL keys
 * that are taken there. Derived: the hourly check writes it again, so there is no backfill. No
 * foreign key leaves the module; the rows go with the attachment, as `website_rule_admissions` do.
 */
export class Migration20261228T081119ProductVisibilityRulesWebsiteRuleLeftOffs extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "website_rule_left_offs" (
        "sales_channel_id" uuid not null,
        "product_id" uuid not null,
        "conflicts" jsonb not null,
        constraint "website_rule_left_offs_pkey" primary key ("sales_channel_id", "product_id")
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "website_rule_left_offs";`);
  }
}
