import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3765 — a refund or a credit of an order with no recorded payment, settled on the operator's
 * statement that the money did arrive. Refunds settled before were not asked, so they state nothing.
 */
export class Migration20261229T094500ReturnsRefundPaymentStatedReceived extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "refunds" add column if not exists "payment_stated_received" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "refunds" drop column if exists "payment_stated_received";`);
  }
}
