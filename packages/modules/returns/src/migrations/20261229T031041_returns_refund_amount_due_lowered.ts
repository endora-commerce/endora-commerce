import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3757 — the part of a refund that was not paid out, because no payment
 * was recorded for the order: what the customer has to pay for it is lower by
 * this. Refunds settled before keep `null`, and what they recorded stands.
 */
export class Migration20261229T031041ReturnsRefundAmountDueLowered extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "refunds" add column if not exists "amount_due_lowered" numeric(14,2) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "refunds" drop column if exists "amount_due_lowered";`);
  }
}
