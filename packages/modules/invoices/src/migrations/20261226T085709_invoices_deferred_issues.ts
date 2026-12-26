import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2903 — `invoice_deferred_issues`: the orders whose automatic VAT
 * invoice was due while a return had a settlement started and not finished.
 * One row per order, deleted with the issue of its invoice.
 *
 * Starts empty: an invoice an older version did not issue is not known here.
 * No foreign key to `orders`, as `invoices` has none. `down()` drops the
 * table, and with it the waits: those orders are invoiced by hand.
 */
export class Migration20261226T085709InvoicesDeferredIssues extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "invoice_deferred_issues" (
        "order_id" uuid not null,
        "return_case_id" uuid null,
        "return_reference" varchar(64) null,
        "refusal_code" varchar(64) null,
        "created_at" timestamptz not null,
        constraint "invoice_deferred_issues_pkey" primary key ("order_id")
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "invoice_deferred_issues";`);
  }
}
