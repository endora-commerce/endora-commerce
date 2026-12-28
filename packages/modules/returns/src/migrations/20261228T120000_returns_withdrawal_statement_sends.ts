import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #905 — what a withdrawal statement still has to record:
 * - `acknowledgement_copy_sent_at`: the copy to the account's own address went out, so a retry
 *   repeats neither of the two e-mails;
 * - `not_included_lines`: what a withdrawal from the whole order left out, because it cannot be
 *   returned;
 * - `submission_digest`: a digest of the confirmed content, which tells a repeated confirmation from
 *   another one sent with the same id.
 *
 * Nullable columns without a default; nothing wrote a statement before.
 */
export class Migration20261228T120000ReturnsWithdrawalStatementSends extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "return_withdrawal_statements"
        add column if not exists "acknowledgement_copy_sent_at" timestamptz null,
        add column if not exists "not_included_lines" jsonb null,
        add column if not exists "submission_digest" varchar(64) null;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`
      alter table "return_withdrawal_statements"
        drop column if exists "submission_digest",
        drop column if exists "not_included_lines",
        drop column if exists "acknowledgement_copy_sent_at";
    `);
  }
}
