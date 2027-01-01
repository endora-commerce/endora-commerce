import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2787 (PR 3) — what the operator withheld on a return line, and the
 * debit note damages are documented on.
 *
 * `return_case_items`: `deduction_kind` (`fee` or `damages`), the gross
 * `deduction_amount` withheld below the line's effective default, and the
 * operator's `deduction_reason`. A kind never comes without an amount. No
 * backfill: a line settled before this change reads null, which every reader
 * takes as a fee (D-3), its amount replayed from what the settlement stored.
 *
 * `return_cases`: the outcome of the debit note a settlement with damages asks
 * `invoices` for (`issued`, `failed`, `unavailable`), and the note's id and
 * number. `invoices` is a non-binding edge, so there is no foreign key: the
 * number is kept here so the case still names its note while `invoices` is off.
 *
 * `down()` drops the constraints and the six columns: the kinds, reasons and
 * note outcomes recorded since are lost. The notes themselves stay in
 * `invoices`.
 */
export class Migration20261221T133825ReturnsDeductionKindAndDebitNote extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "return_case_items"
        add column if not exists "deduction_kind" varchar(16) null,
        add column if not exists "deduction_amount" numeric(14,2) null,
        add column if not exists "deduction_reason" varchar(200) null;
    `);
    this.addSql(`
      alter table "return_case_items"
        add constraint "return_case_items_deduction_kind_check"
          check ("deduction_kind" in ('fee', 'damages')),
        add constraint "return_case_items_deduction_amount_check"
          check ("deduction_amount" is null or "deduction_amount" >= 0),
        add constraint "return_case_items_deduction_pair_check"
          check (("deduction_kind" is null) = ("deduction_amount" is null));
    `);
    this.addSql(`
      alter table "return_cases"
        add column if not exists "debit_note_outcome" varchar(16) null,
        add column if not exists "debit_note_id" uuid null,
        add column if not exists "debit_note_number" varchar(64) null;
    `);
    this.addSql(`
      alter table "return_cases"
        add constraint "return_cases_debit_note_outcome_check"
          check ("debit_note_outcome" in ('issued', 'failed', 'unavailable'));
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`
      alter table "return_cases"
        drop constraint if exists "return_cases_debit_note_outcome_check",
        drop column if exists "debit_note_number",
        drop column if exists "debit_note_id",
        drop column if exists "debit_note_outcome";
    `);
    this.addSql(`
      alter table "return_case_items"
        drop constraint if exists "return_case_items_deduction_pair_check",
        drop constraint if exists "return_case_items_deduction_amount_check",
        drop constraint if exists "return_case_items_deduction_kind_check",
        drop column if exists "deduction_reason",
        drop column if exists "deduction_amount",
        drop column if exists "deduction_kind";
    `);
  }
}
