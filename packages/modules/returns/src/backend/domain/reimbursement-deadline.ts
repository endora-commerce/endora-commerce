import type { ReimbursementState } from '@endora-commerce/contracts';
import { periodEndAfter } from './withdrawal-period.js';

/**
 * The 14 days a trader has to reimburse a consumer who withdrew — pure domain
 * (issue #905, design D2). They run from the day the withdrawal was received
 * (Directive 2011/83 art. 13(1)), counted as every period of `returns` is. The
 * trader may withhold the refund until the goods, or the proof that they were
 * sent back, arrive (art. 13(3)); a case withdrawn before its order was completed
 * waits for neither, because nothing may ever come back. A refund that a person sends counts as made
 * once an operator confirms the payout (owner ruling on #905).
 */
export const REIMBURSEMENT_DAYS = 14;

/** From how many days before the due date a case is `due_soon`. */
const DUE_SOON_DAYS = 3;

/** The last instant to reimburse a withdrawal received at `receivedAt`. */
export function reimbursementDueAt(receivedAt: Date, timeZone: string): Date {
  return periodEndAfter(receivedAt, REIMBURSEMENT_DAYS, timeZone);
}

/** Up to when a due date is `due_soon` at `now`; the list filters by it too. */
export function dueSoonUntil(now: Date): Date {
  return new Date(now.getTime() + DUE_SOON_DAYS * 24 * 60 * 60 * 1000);
}

/** What the state is judged by: the case's own columns, and its refund's. */
export interface ReimbursementFacts {
  readonly consumerWithdrawal?: boolean | null;
  readonly reimbursementDueAt?: Date | null;
  /** An operator took the case out of the deadline. */
  readonly reimbursementExcludedAt?: Date | null;
  readonly goodsReceivedAt?: Date | null;
  readonly returnProofAt?: Date | null;
  /** The consumer withdrew before the order was completed: the goods may never have left the shop. */
  readonly withdrawnBeforeCompletion?: boolean;
  readonly resolutionType?: string | null;
  /** A settlement that moves money was started and not finished. */
  readonly settlementDecidedAt?: Date | null;
  /** The refund waits for a person to send it, or to confirm that they did. */
  readonly payoutPending: boolean;
  /** The case is in a terminal status. */
  readonly closed: boolean;
}

/** Where the case stands, or `null` when the deadline does not apply to it. */
export function reimbursementState(facts: ReimbursementFacts, now: Date): ReimbursementState | null {
  if (facts.consumerWithdrawal !== true || !facts.reimbursementDueAt || facts.reimbursementExcludedAt) return null;
  // Settled before closed: a case is closed after its settlement, also while its payout waits.
  if (facts.resolutionType) return facts.payoutPending ? 'payout_pending' : 'reimbursed';
  // Money may have moved: a gateway may have been asked for it and not have confirmed it.
  if (facts.settlementDecidedAt) return 'settlement_unfinished';
  // Rejected or cancelled: whoever closed it dealt with it.
  if (facts.closed) return null;
  if (!facts.goodsReceivedAt && !facts.returnProofAt && !facts.withdrawnBeforeCompletion) return 'awaiting_goods';
  if (facts.reimbursementDueAt.getTime() < now.getTime()) return 'overdue';
  return facts.reimbursementDueAt.getTime() <= dueSoonUntil(now).getTime() ? 'due_soon' : 'on_track';
}

/** What the admin bell says about the deadline, in the order it says it. */
export type ReimbursementAlert = 'due_soon' | 'overdue';

/**
 * What the bell has to say about a case, or `null`: that the refund is due
 * soon, once, and that the due date passed without the money being confirmed,
 * once. Goods that are awaited say nothing: the refund may be withheld.
 */
export function reimbursementAlert(state: ReimbursementState | null, pastDue: boolean): ReimbursementAlert | null {
  if (state === null || state === 'reimbursed' || state === 'awaiting_goods') return null;
  if (pastDue) return 'overdue';
  return state === 'due_soon' ? 'due_soon' : null;
}

/** The consumer withdrew before the order was completed, and no goods came back or are on their way. */
export function goodsNotExpected(facts: {
  readonly withdrawnBeforeCompletion?: boolean;
  readonly goodsReceivedAt?: Date | null;
  readonly returnProofAt?: Date | null;
}): boolean {
  return facts.withdrawnBeforeCompletion === true && !facts.goodsReceivedAt && !facts.returnProofAt;
}
