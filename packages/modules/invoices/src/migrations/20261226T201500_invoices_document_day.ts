import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3424 — the day a document is dated, stored when it is issued. Nothing is filled in: a
 * document issued before keeps the day it has printed, the one of `issued_at` in UTC.
 *
 * The index serves the invoice list, newest first, and its date filter, as the debit notes' does.
 */
export class Migration20261226T201500InvoicesDocumentDay extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "invoices" add column if not exists "issued_on" date null;`);
    this.addSql(`alter table "debit_notes" add column if not exists "issued_on" date null;`);
    this.addSql(`create index if not exists "invoices_issued_at_index" on "invoices" ("issued_at", "id");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "invoices_issued_at_index";`);
    this.addSql(`alter table "debit_notes" drop column if exists "issued_on";`);
    this.addSql(`alter table "invoices" drop column if exists "issued_on";`);
  }
}
