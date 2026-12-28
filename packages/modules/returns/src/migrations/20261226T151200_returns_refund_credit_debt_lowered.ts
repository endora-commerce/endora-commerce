import { Migration } from '@mikro-orm/migrations';

/**
 * `refunds.credit_debt_lowered` (issue #3395): the part of a refund or a credit
 * that lowered what was owed for the order on a credit limit, so the case can
 * say that it was not paid out, also while `credit_limits` is off.
 *
 * `null` on every refund made before: nothing recorded it for them.
 */
export class Migration20261226T151200ReturnsRefundCreditDebtLowered extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "refunds" add column if not exists "credit_debt_lowered" numeric(14, 2) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "refunds" drop column if exists "credit_debt_lowered";`);
  }
}
