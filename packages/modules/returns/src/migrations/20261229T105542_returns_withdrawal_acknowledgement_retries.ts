import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #905 (owner ruling of 2026-12-29) — the acknowledgement of a withdrawal is tried again
 * until it is sent: hourly for the first day after the statement, then once a day. What the
 * schedule and the operator's screen need of each statement:
 * - `acknowledgement_last_attempt_at`: when it was last tried, so the next pass knows whether it
 *   is due;
 * - `acknowledgement_last_failure`: why it did not go out then, as a code of the sender's answer.
 *
 * Nullable columns without a default and no data change: a statement that gave up under the old
 * five-pass rule has no time of a last attempt, which the new rule reads as due at once.
 */
export class Migration20261229T105542ReturnsWithdrawalAcknowledgementRetries extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "return_withdrawal_statements"
        add column if not exists "acknowledgement_last_attempt_at" timestamptz null,
        add column if not exists "acknowledgement_last_failure" varchar(32) null;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`
      alter table "return_withdrawal_statements"
        drop column if exists "acknowledgement_last_failure",
        drop column if exists "acknowledgement_last_attempt_at";
    `);
  }
}
