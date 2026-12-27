import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3389 — the two languages a debit note was issued in, the labels it was issued with, and its lines in the second one, stored
 * as an invoice's are. Nothing is filled in: a note issued before keeps its print, in Polish only.
 */
const COLUMNS: ReadonlyArray<readonly [table: string, column: string, type: string]> = [
  ['debit_notes', 'primary_language', 'varchar(16)'],
  ['debit_notes', 'secondary_language', 'varchar(16)'],
  ['debit_notes', 'issued_labels', 'jsonb'],
  ['debit_note_lines', 'secondary_name', 'varchar(512)'],
];

export class Migration20261226T132415InvoicesDebitNoteTwoLanguages extends Migration {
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
