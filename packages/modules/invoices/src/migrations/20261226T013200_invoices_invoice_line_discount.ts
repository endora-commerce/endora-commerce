import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #926 — `invoice_lines.discount_net`: the discount a goods line carries,
 * net. The line's `net_value` is after it, `quantity × unit_net_price` before.
 * `0` on every line issued before, whose document states the discount on a line
 * of its own; issued documents are never rewritten.
 *
 * `down` refuses while a line holds a discount: without the column the line's
 * unit price and quantity no longer explain its net. It exists for a
 * development rollback.
 */
export class Migration20261226T013200InvoicesInvoiceLineDiscount extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "invoice_lines" add column if not exists "discount_net" numeric(14,2) not null default 0;');
  }

  override async down(): Promise<void> {
    this.addSql(`do $$ begin
  if exists (select 1 from "invoice_lines" where "discount_net" <> 0) then
    raise exception 'invoice_lines.discount_net holds the discount of issued invoices; it cannot be dropped';
  end if;
end $$;`);
    this.addSql('alter table "invoice_lines" drop column if exists "discount_net";');
  }
}
