import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3412 — `refunds.corrective_invoice_outcome` gains `replaced`: another
 * document stands in for the correction. The operator enters its number and
 * date, which are set exactly then.
 */
export class Migration20261226T165000ReturnsRefundCorrectionReplaced extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "refunds" add column if not exists "correction_replaced_by_number" varchar(128) null;`);
    this.addSql(`alter table "refunds" add column if not exists "correction_replaced_by_date" date null;`);
    this.addSql(`alter table "refunds" drop constraint if exists "refunds_corrective_invoice_outcome_check";`);
    this.addSql(`
      alter table "refunds"
        add constraint "refunds_corrective_invoice_outcome_check"
        check ("corrective_invoice_outcome" in ('issued', 'not_due', 'not_requested', 'awaiting_invoice', 'failed', 'replaced'));
    `);
    this.addSql(`
      alter table "refunds"
        add constraint "refunds_correction_replaced_check"
        check (
          ("corrective_invoice_outcome" = 'replaced') = ("correction_replaced_by_number" is not null)
          and ("correction_replaced_by_number" is null) = ("correction_replaced_by_date" is null)
        );
    `);
  }

  override async down(): Promise<void> {
    // An older version knows no replacing document. `not_requested` says that no
    // correction follows, which is true; the document's number and date are lost.
    this.addSql(`alter table "refunds" drop constraint if exists "refunds_correction_replaced_check";`);
    this.addSql(`update "refunds" set "corrective_invoice_outcome" = 'not_requested' where "corrective_invoice_outcome" = 'replaced';`);
    this.addSql(`alter table "refunds" drop constraint if exists "refunds_corrective_invoice_outcome_check";`);
    this.addSql(`
      alter table "refunds"
        add constraint "refunds_corrective_invoice_outcome_check"
        check ("corrective_invoice_outcome" in ('issued', 'not_due', 'not_requested', 'awaiting_invoice', 'failed'));
    `);
    this.addSql(`alter table "refunds" drop column if exists "correction_replaced_by_date";`);
    this.addSql(`alter table "refunds" drop column if exists "correction_replaced_by_number";`);
  }
}
