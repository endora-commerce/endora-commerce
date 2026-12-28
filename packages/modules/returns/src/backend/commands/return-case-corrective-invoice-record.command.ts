import type { Command } from '@endora-commerce/platform/commands';
import type { CorrectionReplacement } from '@endora-commerce/contracts';
import { Refund } from '../entities/refund.entity.js';

/** The Command that moves a refund's corrective-invoice outcome (issue #2754). */
export const RETURN_CASE_CORRECTIVE_INVOICE_RECORD_ACTION = 'return_case.corrective_invoice.record';

/** Who asked: the order's first VAT invoice, issued, or an operator on the case. */
export type CorrectiveInvoiceTrigger = 'invoice_issued' | 'operator';

export interface RecordCorrectiveInvoiceInput {
  readonly returnCaseId: string;
  readonly refundId: string;
  readonly next:
    | { outcome: 'issued'; invoiceId: string }
    | { outcome: 'failed' }
    /** Issue #3412 — another document stands in for the correction. */
    | { outcome: 'replaced'; document: CorrectionReplacement };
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
      const before = {
        refundId: row.id,
        correctiveInvoice: row.correctiveInvoiceOutcome,
        ...replacementAudit(replacementOf(row)),
      };
      row.correctiveInvoiceOutcome = next.outcome;
      row.correctiveInvoiceId = next.outcome === 'issued' ? next.invoiceId : null;
      row.correctionReplacedByNumber = next.outcome === 'replaced' ? next.document.number : null;
      row.correctionReplacedByDate = next.outcome === 'replaced' ? next.document.date : null;
      await em.flush();
      return {
        result: undefined,
        before,
        after: {
          refundId: row.id,
          correctiveInvoice: next.outcome,
          ...(next.outcome === 'issued' ? { correctiveInvoiceId: next.invoiceId } : {}),
          ...replacementAudit(next.outcome === 'replaced' ? next.document : null),
          trigger: input.trigger,
          ...(input.includedInReturnCaseIds && input.includedInReturnCaseIds.length > 0
            ? { includedInReturnCaseIds: [...input.includedInReturnCaseIds] }
            : {}),
        },
      };
    },
  };
}

/** Issue #3412 — the document entered in place of the correction, as stored. */
export function replacementOf(row: Pick<Refund, 'correctionReplacedByNumber' | 'correctionReplacedByDate'>): CorrectionReplacement | null {
  const { correctionReplacedByNumber: number, correctionReplacedByDate: date } = row;
  return number && date ? { number, date } : null;
}

/** The document's number and date: the audit entry must name what replaced the correction (owner decision on #3412). */
export const replacementAudit = (document: CorrectionReplacement | null) =>
  document ? { replacedByNumber: document.number, replacedByDate: document.date } : {};
