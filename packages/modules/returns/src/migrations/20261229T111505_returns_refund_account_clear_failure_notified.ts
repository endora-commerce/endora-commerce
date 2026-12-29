import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #905 (owner ruling of 2026-12-29) — when the hourly pass cannot clear a refund account number
 * 30 days after the case closed, the administrators are told through the bell, once per case.
 * `refund_account_clear_failure_notified_at` is when they were told, so a pass that fails again does
 * not tell them again.
 *
 * A nullable column without a default; no data change.
 */
export class Migration20261229T111505ReturnsRefundAccountClearFailureNotified extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "return_cases" add column if not exists "refund_account_clear_failure_notified_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "return_cases" drop column if exists "refund_account_clear_failure_notified_at";`);
  }
}
