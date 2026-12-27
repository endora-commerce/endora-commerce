import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #926 — the order's discount on the lines it comes off, so it lowers
 * their VAT:
 *
 * - `order_items.discount_amount` and `discount_net`: what the discount took off
 *   the line, gross and net, written at placement and read by every document the
 *   order produces.
 * - `orders.vat_method` admits `per_rate_discount` (17 characters; the column
 *   was `varchar(16)`): an order placed with its discount on its lines.
 *
 * No backfill: an order placed before keeps its discount off the gross, without
 * VAT, on every document it will ever produce, because that is what it charged.
 *
 * `down` restores the narrower column and constraint and fails if a row already
 * holds `per_rate_discount`; it exists for a development rollback.
 */
export class Migration20261226T013100OrdersOrderItemDiscounts extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      'alter table "order_items" add column if not exists "discount_amount" numeric(14,2) not null default 0, add column if not exists "discount_net" numeric(14,2) not null default 0;',
    );
    this.addSql('alter table "orders" drop constraint if exists "orders_vat_method_check";');
    this.addSql('alter table "orders" alter column "vat_method" type varchar(24);');
    this.addSql(
      `alter table "orders" add constraint "orders_vat_method_check" check ("vat_method" is null or "vat_method" in ('per_rate', 'per_rate_charges', 'per_rate_discount'));`,
    );
  }

  override async down(): Promise<void> {
    this.addSql('alter table "orders" drop constraint if exists "orders_vat_method_check";');
    this.addSql(
      `alter table "orders" add constraint "orders_vat_method_check" check ("vat_method" is null or "vat_method" in ('per_rate', 'per_rate_charges'));`,
    );
    this.addSql('alter table "orders" alter column "vat_method" type varchar(16);');
    this.addSql('alter table "order_items" drop column if exists "discount_net", drop column if exists "discount_amount";');
  }
}
