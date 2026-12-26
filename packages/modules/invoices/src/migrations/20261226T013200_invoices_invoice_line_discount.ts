import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #926 — `invoice_lines.discount_net`: the discount a goods line carries,
 * net. The line's `net_value` is after it, `quantity × unit_net_price` before.
 * `0` on every line issued before, whose document states the discount on a line
 * of its own; issued documents are never rewritten.
 */
export class Migration20261226T013200InvoicesInvoiceLineDiscount extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "invoice_lines" add column if not exists "discount_net" numeric(14,2) not null default 0;');
  }

  override async down(): Promise<void> {
    this.addSql('alter table "invoice_lines" drop column if exists "discount_net";');
  }
}
