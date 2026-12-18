import { Migration } from '@mikro-orm/migrations';

/**
 * `refunds.corrective_invoice_outcome` gains `awaiting_invoice` and `failed`
 * (issue #2754).
 *
 * A complaint settled with money before the order's first VAT invoice is a
 * price reduction granted after delivery: the invoice is issued at full value
 * and a correction follows it. Until that invoice exists the refund is
 * `awaiting_invoice`; afterwards it is `issued`, or `failed` when the
 * correction could not be made and an operator issues it from the case.
 * `not_due` stays final for a return settled before the invoice, whose goods
 * drop off it.
 *
 * Nothing is backfilled: a `not_due` row written before this release keeps its
 * answer on the row. A complaint's `not_due` — 0.115.0 wrote it for a
 * complaint settled before the invoice — is read as waiting at runtime, by
 * `returnCaseCommandPort` after the order's first VAT invoice and by the
 * operator's *Issue corrective invoice* on the case.
 */
export class Migration20261218T210555ReturnsRefundCorrectiveInvoiceAwaiting extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "refunds"
        drop constraint if exists "refunds_corrective_invoice_outcome_check";
    `);
    this.addSql(`
      alter table "refunds"
        add constraint "refunds_corrective_invoice_outcome_check"
        check ("corrective_invoice_outcome" in ('issued', 'not_due', 'not_requested', 'awaiting_invoice', 'failed'));
    `);
  }

  override async down(): Promise<void> {
    // The two new answers have no older equivalent that is true: a refund
    // still waiting for its invoice, or one whose correction failed, was not
    // "never due". `not_requested` claims nothing, as the D-92 backfill did.
    this.addSql(`
      update "refunds"
         set "corrective_invoice_outcome" = 'not_requested'
       where "corrective_invoice_outcome" in ('awaiting_invoice', 'failed');
    `);
    this.addSql(`
      alter table "refunds"
        drop constraint if exists "refunds_corrective_invoice_outcome_check";
    `);
    this.addSql(`
      alter table "refunds"
        add constraint "refunds_corrective_invoice_outcome_check"
        check ("corrective_invoice_outcome" in ('issued', 'not_due', 'not_requested'));
    `);
  }
}
