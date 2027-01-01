import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2820 — a correction states why it corrects and what caused it:
 * `invoices.correction_reason`, one text of at most 256 characters in the
 * document's language, and `invoices.correction_cause`. Both are null on every
 * other kind and on every correction issued before them; nothing is backfilled.
 */
export class Migration20261222T073820InvoicesCorrectionReason extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "invoices" add column if not exists "correction_reason" varchar(256) null;');
    this.addSql('alter table "invoices" add column if not exists "correction_cause" varchar(16) null;');
    this.addSql('alter table "invoices" drop constraint if exists "invoices_correction_cause_check";');
    this.addSql(
      `alter table "invoices" add constraint "invoices_correction_cause_check" check ("correction_cause" is null or "correction_cause" in ('return', 'complaint', 'refused_parcel', 'mixed'));`,
    );
  }

  override async down(): Promise<void> {
    this.addSql('alter table "invoices" drop constraint if exists "invoices_correction_cause_check";');
    this.addSql('alter table "invoices" drop column if exists "correction_cause";');
    this.addSql('alter table "invoices" drop column if exists "correction_reason";');
  }
}
