import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #905 — one try of a withdrawal's acknowledgement at a time. The hourly retry and an operator's
 * *Send the confirmation again* claim the statement before they ask the mail server, in one statement
 * of its own, and let it go after: `acknowledgement_claimed_until` is until when the claim holds, so a
 * process that died with it does not keep the acknowledgement from going out.
 *
 * A nullable column without a default; no data change.
 */
export class Migration20261229T135132ReturnsWithdrawalAcknowledgementClaim extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "return_withdrawal_statements" add column if not exists "acknowledgement_claimed_until" timestamptz null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "return_withdrawal_statements" drop column if exists "acknowledgement_claimed_until";`);
  }
}
