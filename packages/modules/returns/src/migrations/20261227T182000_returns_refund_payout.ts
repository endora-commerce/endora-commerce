import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #905 — whether a person sends a refund's money, and when an operator
 * confirmed that they did. Of the refunds settled before, only those recorded as
 * waiting to be settled by hand (`pending_manual`) are asked about: nothing on
 * the others says whether a gateway or a person sent them.
 */
export class Migration20261227T182000ReturnsRefundPayout extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "refunds"
        add column if not exists "payout_due" boolean not null default false,
        add column if not exists "paid_out_at" timestamptz null,
        add column if not exists "paid_out_by_admin_user_id" uuid null;
    `);
    this.addSql(`
      update "refunds" set "payout_due" = true
       where "settlement_state" = 'pending_manual' and "amount" > coalesce("credit_debt_lowered", 0);
    `);
    this.addSql(`
      alter table "refunds"
        add constraint "refunds_paid_out_check"
        check (("paid_out_at" is null or "payout_due") and ("paid_out_by_admin_user_id" is null or "paid_out_at" is not null));
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "refunds" drop constraint if exists "refunds_paid_out_check";`);
    this.addSql(`
      alter table "refunds"
        drop column if exists "paid_out_by_admin_user_id",
        drop column if exists "paid_out_at",
        drop column if exists "payout_due";
    `);
  }
}
