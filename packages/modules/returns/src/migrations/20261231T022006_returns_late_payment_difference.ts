import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3887 — a consumer's withdrawal settled with nothing paid out (#3757) whose order a payment
 * received later overpaid: how much of the difference is still owed, and by when. Both start empty;
 * the hourly `returns-housekeeping` judges the settled withdrawals.
 */
export class Migration20261231T022006ReturnsLatePaymentDifference extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "return_cases" add column if not exists "difference_owed" numeric(14,2) null;`);
    this.addSql(`alter table "return_cases" add column if not exists "difference_due_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "return_cases" drop column if exists "difference_due_at";`);
    this.addSql(`alter table "return_cases" drop column if exists "difference_owed";`);
  }
}
