import type { Command } from '@endora-commerce/platform/commands';
import { InvoiceDeferredIssue } from '../entities/invoice-deferred-issue.entity.js';

/**
 * An order's automatic VAT invoice that waits for a return to be settled
 * (issue #2903), and the end of the wait when there is nothing left to
 * invoice. The third way out, the invoice itself, deletes the row within
 * `invoice.issued`. The entries name the order; ids and codes only.
 */
export const INVOICE_AUTO_ISSUE_DEFERRED_ACTION = 'invoice.auto_issue_deferred';
export const INVOICE_AUTO_ISSUE_WITHDRAWN_ACTION = 'invoice.auto_issue_withdrawn';

export interface DeferInvoiceCommandInput {
  readonly orderId: string;
  readonly returnCaseId: string | null;
  readonly returnReference: string | null;
  /** Why it was refused, when no return is in the way. */
  readonly refusalCode?: string;
}

export function makeDeferInvoiceCommand(input: DeferInvoiceCommandInput): Command<void> {
  return {
    action: INVOICE_AUTO_ISSUE_DEFERRED_ACTION,
    objectType: 'order',
    objectId: input.orderId,
    run: async ({ em }) => {
      // Two status changes at a time defer once; the first moment due is kept.
      await em.upsert(
        InvoiceDeferredIssue,
        { ...input, refusalCode: input.refusalCode ?? null, createdAt: new Date() },
        { onConflictFields: ['orderId'], onConflictMergeFields: ['returnCaseId', 'returnReference', 'refusalCode'] },
      );
      return {
        result: undefined,
        before: null,
        after: {
          orderId: input.orderId,
          returnCaseId: input.returnCaseId,
          ...(input.refusalCode ? { reason: input.refusalCode } : {}),
        },
      };
    },
  };
}

export function makeWithdrawDeferredInvoiceCommand(input: { readonly orderId: string; readonly reason: string }): Command<void> {
  return {
    action: INVOICE_AUTO_ISSUE_WITHDRAWN_ACTION,
    objectType: 'order',
    objectId: input.orderId,
    run: async ({ em }) => {
      await em.nativeDelete(InvoiceDeferredIssue, { orderId: input.orderId });
      return { result: undefined, before: null, after: { orderId: input.orderId, reason: input.reason } };
    },
  };
}
