import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/202-product-visibility-rules/` R-11, data-model §3 — the admissions ledger records the
 * product's **effective** channel status on the channel at admission (`'active'` / `'inactive'`):
 * the first channel-status write after admission is exempt from the reactivation hook (FR-093,
 * Q1 A) only while that status is still what admission recorded, so a write nobody hooked in
 * between (a bulk channel status, FR-113) cannot hand its successor the exemption.
 *
 * Backfill: none — an existing row reads `null`, "unknown", which is never exempt. Computing it
 * from today's values would record a status a bulk edit may already have changed (the very case
 * this closes); `null` costs at most one evict and re-admission, and never shows a product early.
 */
export class Migration20261130T111117ProductVisibilityRulesAdmittedChannelStatus extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "website_rule_admissions"
        add column "admitted_channel_status" varchar(16) null,
        add constraint "website_rule_admissions_admitted_channel_status_check"
          check ("admitted_channel_status" in ('active', 'inactive'));
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "website_rule_admissions" drop constraint if exists "website_rule_admissions_admitted_channel_status_check";`);
    this.addSql(`alter table "website_rule_admissions" drop column if exists "admitted_channel_status";`);
  }
}
