import type { Command } from '@endora-commerce/platform/commands';
import { Refund } from '../entities/refund.entity.js';

/** The Command that moves a refund's corrective-invoice outcome (issue #2754). */
export const RETURN_CASE_CORRECTIVE_INVOICE_RECORD_ACTION = 'return_case.corrective_invoice.record';

/** Who asked: the order's first VAT invoice, issued, or an operator on the case. */
export type CorrectiveInvoiceTrigger = 'invoice_issued' | 'operator';

export interface RecordCorrectiveInvoiceInput {
  readonly returnCaseId: string;
  readonly refundId: string;
  readonly next: { outcome: 'issued'; invoiceId: string } | { outcome: 'failed' };
  readonly trigger: CorrectiveInvoiceTrigger;
  /**
   * Issue #2787 (Q-B) — the return cases whose corrections carry this
   * complaint's money: its line came back in full before the first VAT
   * invoice. Ids only. Absent: the refund has a correction of its own.
   */
  readonly includedInReturnCaseIds?: readonly string[];
}

/**
 * `return_case.corrective_invoice.record` — the refund's outcome, by code, and
 * the correction by id: names and structure only (#470). The `before` state
 * names the outcome it moved from, `not_due` included for a complaint 0.115.0
 * settled before the order's first VAT invoice.
 */
export function makeRecordCorrectiveInvoiceCommand(input: RecordCorrectiveInvoiceInput): Command<void> {
  const { next } = input;
  return {
    action: RETURN_CASE_CORRECTIVE_INVOICE_RECORD_ACTION,
    objectType: 'return_case',
    objectId: input.returnCaseId,
    run: async ({ em }) => {
      const row = await em.findOneOrFail(Refund, { id: input.refundId });
      const before = { refundId: row.id, correctiveInvoice: row.correctiveInvoiceOutcome };
      row.correctiveInvoiceOutcome = next.outcome;
      row.correctiveInvoiceId = next.outcome === 'issued' ? next.invoiceId : null;
      await em.flush();
      return {
        result: undefined,
        before,
        after: {
          refundId: row.id,
          correctiveInvoice: next.outcome,
          ...(next.outcome === 'issued' ? { correctiveInvoiceId: next.invoiceId } : {}),
          trigger: input.trigger,
          ...(input.includedInReturnCaseIds && input.includedInReturnCaseIds.length > 0
            ? { includedInReturnCaseIds: [...input.includedInReturnCaseIds] }
            : {}),
        },
      };
    },
  };
}
