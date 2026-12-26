import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2556 — the two languages a document was issued in, and its texts in the second one, and
 * the labels of its PDF in both. A PDF
 * is rendered on every download, so they are stored with the document and never read from the order
 * or a setting again. Nothing is filled in: a document issued before has no languages and keeps its
 * print, in Polish only.
 */
const COLUMNS: ReadonlyArray<readonly [table: string, column: string, type: string]> = [
  ['invoices', 'primary_language', 'varchar(16)'],
  ['invoices', 'secondary_language', 'varchar(16)'],
  ['invoices', 'secondary_payment_method', 'varchar(64)'],
  ['invoices', 'secondary_correction_reason', 'text'],
  ['invoices', 'issued_labels', 'jsonb'],
  ['invoice_lines', 'secondary_name', 'varchar(512)'],
  ['invoice_lines', 'secondary_unit', 'varchar(32)'],
];

export class Migration20261226T120551InvoicesTwoLanguages extends Migration {
  override async up(): Promise<void> {
    for (const [table, column, type] of COLUMNS) {
      this.addSql(`alter table "${table}" add column if not exists "${column}" ${type} null;`);
    }
  }

  override async down(): Promise<void> {
    for (const [table, column] of COLUMNS) {
      this.addSql(`alter table "${table}" drop column if exists "${column}";`);
    }
  }
}
