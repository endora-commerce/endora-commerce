import type { DebitNotePort, OrderReturnContextPort } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import type { ReturnCase } from '../entities/return-case.entity.js';
import type { ReturnCaseScope } from './return-case-scope.js';

export interface DebitNoteEmailDeps {
  debitNote: Pick<DebitNotePort, 'emailForReturn'>;
  orderContext: OrderReturnContextPort;
  scope: Pick<ReturnCaseScope, 'reads'>;
}

/** Sends the buyer the debit note of a settled case; never awaited, and never fails the caller. */
export type DebitNoteEmail = (rc: ReturnCase) => void;

/**
 * Issue #3284 — the debit note's e-mail, asked of `invoices` once the case is
 * settled. It goes to the buyer of the order, who may not be the one who filed
 * the return: the link to the return is only for a buyer who can open it.
 */
export function createDebitNoteEmail(deps: DebitNoteEmailDeps): DebitNoteEmail {
  const send = async (rc: ReturnCase): Promise<void> => {
    if (!rc.orderId) return;
    const buyer = (await deps.orderContext.getReturnContext(rc.orderId))?.customerAccountId ?? null;
    await deps.debitNote.emailForReturn({
      returnCaseId: rc.id,
      buyerReadsReturn: buyer !== null && (await deps.scope.reads(rc, buyer)),
    });
  };
  return (rc) => {
    send(rc).catch((error: unknown) => {
      console.warn('[returns] the debit note e-mail was not sent', {
        returnCaseId: rc.id,
        // Logged, not re-thrown: nobody awaits this, so a rejection would end the process.
        reason: error instanceof ModuleDisabledError ? 'module_disabled' : 'failed',
        error: error instanceof Error ? error.message : error,
      });
    });
  };
}
