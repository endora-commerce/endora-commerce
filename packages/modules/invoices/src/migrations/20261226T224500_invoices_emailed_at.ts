import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3448 — when a document's e-mail was sent, so that the proforma of a placed order is never
 * e-mailed twice. Nothing is filled in: only a proforma the shop issues by itself reads it.
 */
export class Migration20261226T224500InvoicesEmailedAt extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "invoices" add column if not exists "emailed_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "invoices" drop column if exists "emailed_at";`);
  }
}
