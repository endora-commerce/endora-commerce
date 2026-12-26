import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3282 — the wording a correction was issued with
 * (`invoices.correction_wording`). A PDF is rendered on every download, so this
 * keeps the print of an issued document: null, and with it the earlier print,
 * on every correction issued before the column and on every other kind. Nothing
 * is backfilled.
 */
export class Migration20261225T205321InvoicesCorrectionWording extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "invoices" add column if not exists "correction_wording" varchar(16) null;');
    this.addSql('alter table "invoices" drop constraint if exists "invoices_correction_wording_check";');
    this.addSql(
      `alter table "invoices" add constraint "invoices_correction_wording_check" check ("correction_wording" is null or "correction_wording" in ('reduction'));`,
    );
  }

  override async down(): Promise<void> {
    this.addSql('alter table "invoices" drop constraint if exists "invoices_correction_wording_check";');
    this.addSql('alter table "invoices" drop column if exists "correction_wording";');
  }
}
