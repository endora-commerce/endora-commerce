import type { DebitNotePort, OrderReturnContextPort } from '@endora-commerce/contracts';
import type { ReturnCaseScope } from './return-case-scope.js';

export interface DebitNoteEmailDeps {
  debitNote: Pick<DebitNotePort, 'emailForReturn'>;
  /** Whether `invoices` is present: off, there is no note to send. */
  available: () => boolean;
  log: (message: string, context: Record<string, unknown>) => void;
  orderContext: Pick<OrderReturnContextPort, 'getReturnContext'>;
  scope: Pick<ReturnCaseScope, 'reads'>;
}

/** What the e-mail needs of the case. */
export interface DebitNoteEmailCase {
  readonly id: string;
  readonly orderId?: string | null;
  readonly customerAccountId?: string | null;
  readonly organizationId?: string | null;
}

/** Sends the buyer the debit note of a settled case; throws when it could not be sent. Answers whether `invoices` was asked. */
export type DebitNoteEmail = (rc: DebitNoteEmailCase) => Promise<boolean>;

/**
 * Issue #3284 — the debit note's e-mail, asked of `invoices` once the case is
 * settled. It goes to the buyer of the order, who may not be the one who filed
 * the return: the link to the return is only for a buyer who can open it, which
 * is decided anew at each attempt of the job that calls this (issue #3513).
 */
export function createDebitNoteEmail(deps: DebitNoteEmailDeps): DebitNoteEmail {
  return async (rc) => {
    if (!rc.orderId) return false;
    if (!deps.available()) {
      deps.log("[returns] the debit note's e-mail was not sent: the invoices module is off", { returnCaseId: rc.id });
      return false;
    }
    const buyer = (await deps.orderContext.getReturnContext(rc.orderId))?.customerAccountId ?? null;
    await deps.debitNote.emailForReturn({
      returnCaseId: rc.id,
      buyerReadsReturn: buyer !== null && (await deps.scope.reads(rc, buyer)),
    });
    return true;
  };
}
