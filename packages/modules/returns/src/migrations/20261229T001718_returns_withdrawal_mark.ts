import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3722 — an operator marks a return as a consumer's withdrawal, whose
 * statement reached the shop outside the storefront: when they did, why, and who.
 * The day the statement was received is `withdrawal_received_at`.
 *
 * No case is marked by the upgrade. Rolling back drops the marks: a case marked
 * since stays a consumer's withdrawal, with its deadline, as one the withdrawal
 * function filed.
 */
export class Migration20261229T001718ReturnsWithdrawalMark extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "return_cases"
        add column if not exists "withdrawal_marked_at" timestamptz null,
        add column if not exists "withdrawal_mark_reason" text null,
        add column if not exists "withdrawal_marked_by_admin_user_id" uuid null;
    `);
    this.addSql(`
      alter table "return_cases"
        add constraint "return_cases_withdrawal_mark_check"
        check ("withdrawal_marked_at" is not null
          or ("withdrawal_mark_reason" is null and "withdrawal_marked_by_admin_user_id" is null));
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "return_cases" drop constraint if exists "return_cases_withdrawal_mark_check";`);
    this.addSql(`
      alter table "return_cases"
        drop column if exists "withdrawal_marked_by_admin_user_id",
        drop column if exists "withdrawal_mark_reason",
        drop column if exists "withdrawal_marked_at";
    `);
  }
}
