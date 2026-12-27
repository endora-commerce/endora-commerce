import { Migration } from '@mikro-orm/migrations';

/**
 * What an order knew of its buyer when it was placed (issue #905): whether the account was a
 * personal one, and whether the billing data held a tax ID. Whether a purchase was a consumer's is
 * decided by that moment, and both can change later. Nullable, and nothing is filled in for older
 * orders: no record says what was known then.
 */
export class Migration20261227T200000OrdersBuyerAtPlacement extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "orders"
        add column if not exists "placed_by_personal_account" boolean null,
        add column if not exists "placed_with_tax_id" boolean null;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`
      alter table "orders"
        drop column if exists "placed_by_personal_account",
        drop column if exists "placed_with_tax_id";
    `);
  }
}
