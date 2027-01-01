import type { ReimbursementState } from '@endora-commerce/contracts';
import { periodEndAfter } from './withdrawal-period.js';

/**
 * The 14 days a trader has to reimburse a consumer who withdrew — pure domain
 * (issue #905, design D2). They run from the day the withdrawal was received
 * (Directive 2011/83 art. 13(1)), counted as every period of `returns` is. The
 * trader may withhold the refund until the goods, or the proof that they were
 * sent back, arrive (art. 13(3)); a case whose goods never left the shop waits for
 * neither, because nothing comes back. A refund that a person sends counts as made
 * once an operator confirms the payout (owner ruling on #905).
 */
export const REIMBURSEMENT_DAYS = 14;

/** From how many days before the due date a case is `due_soon`. */
const DUE_SOON_DAYS = 3;

/** The last instant to reimburse a withdrawal received at `receivedAt`. */
export function reimbursementDueAt(receivedAt: Date, timeZone: string): Date {
  return periodEndAfter(receivedAt, REIMBURSEMENT_DAYS, timeZone);
}

/**
 * Issue #3887 — the last instant to reimburse a difference that a payment received at `paidAt` left
 * owed, after the withdrawal was settled with nothing paid out (#3757): the same days as for any
 * withdrawal, from the day the money came, because nothing was owed before.
 */
export function differenceDueAt(paidAt: Date, timeZone: string): Date {
  return reimbursementDueAt(paidAt, timeZone);
}

/**
 * Issue #3887 — the part of what an order owes back (`owed`) that falls to `caseId`: each case that
 * lowered the amount to pay takes up to what it lowered, in the order given (the earliest settled
 * first), until nothing is left. In grosze, so no float residue is left over.
 */
export function differenceShareOf(
  owed: number,
  lowered: ReadonlyArray<{ readonly returnCaseId: string; readonly lowered: number }>,
  caseId: string,
): number {
  let rest = Math.round(owed * 100);
  for (const entry of lowered) {
    const share = Math.min(rest, Math.round(entry.lowered * 100));
    if (entry.returnCaseId === caseId) return Math.max(share, 0) / 100;
    rest -= share;
  }
  return 0;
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
  /** The shop has received no money for the order, so there is nothing to reimburse. */
  readonly nothingOwed?: boolean;
  /** No goods come back: nothing of the order had been started, or an operator said so. */
  readonly goodsNotExpected?: boolean;
  readonly resolutionType?: string | null;
  /** A settlement that moves money was started and not finished. */
  readonly settlementDecidedAt?: Date | null;
  /** The refund waits for a person to send it, or to confirm that they did. */
  readonly payoutPending: boolean;
  /** The case is in a terminal status. */
  readonly closed: boolean;
  /**
   * Issue #3887 — the deadline of a difference a late payment left owed on a withdrawal settled with
   * nothing paid out; `null` or absent while none is owed.
   */
  readonly differenceDueAt?: Date | null;
}

/** Where the case stands, or `null` when the deadline does not apply to it. */
export function reimbursementState(facts: ReimbursementFacts, now: Date): ReimbursementState | null {
  if (facts.consumerWithdrawal !== true || !facts.reimbursementDueAt || facts.reimbursementExcludedAt) return null;
  // Settled with nothing paid out, and money came later: the difference is owed as a refund not made yet.
  if (facts.differenceDueAt) return openState(facts, facts.differenceDueAt, now);
  // Settled before closed: a case is closed after its settlement, also while its payout waits.
  if (facts.resolutionType) return facts.payoutPending ? 'payout_pending' : 'reimbursed';
  // Money may have moved: a gateway may have been asked for it and not have confirmed it.
  if (facts.settlementDecidedAt) return 'settlement_unfinished';
  // Rejected or cancelled: whoever closed it dealt with it.
  if (facts.closed) return null;
  // Nothing to pay back. Money that arrives later brings the deadline back, counted from the same day.
  if (facts.nothingOwed) return null;
  return openState(facts, facts.reimbursementDueAt, now);
}

/** A refund still to be made by `dueAt`: it may wait for the goods, then it is judged by the date. */
function openState(facts: ReimbursementFacts, dueAt: Date, now: Date): ReimbursementState {
  if (!facts.goodsReceivedAt && !facts.returnProofAt && !facts.goodsNotExpected) return 'awaiting_goods';
  if (dueAt.getTime() < now.getTime()) return 'overdue';
  return dueAt.getTime() <= dueSoonUntil(now).getTime() ? 'due_soon' : 'on_track';
}

/** What the admin bell says about the deadline, in the order it says it. */
export type ReimbursementAlert = 'goods_unknown' | 'due_soon' | 'overdue';

/** From how many days before the due date the bell asks whether goods come back. */
const GOODS_UNKNOWN_DAYS = 2;

/** Up to when a due date makes the bell ask at `now`. */
export const goodsUnknownUntil = (now: Date): Date => new Date(now.getTime() + GOODS_UNKNOWN_DAYS * 24 * 60 * 60 * 1000);

/**
 * What the bell has to say about a case, or `null`: that the refund is due
 * soon, once, and that the due date passed without the money being confirmed,
 * once. While goods are awaited the refund may be withheld, so the bell only asks
 * whether they come back, close to the date, unless somebody has said.
 */
export function reimbursementAlert(
  state: ReimbursementState | null,
  at: { readonly pastDue: boolean; readonly goodsAskable: boolean },
): ReimbursementAlert | null {
  if (state === null || state === 'reimbursed') return null;
  if (state === 'awaiting_goods') return at.goodsAskable ? 'goods_unknown' : null;
  if (at.pastDue) return 'overdue';
  return state === 'due_soon' ? 'due_soon' : null;
}

/** No goods are to come back, and none came back or are on their way. */
export function nothingComesBack(facts: {
  readonly goodsNotExpected?: boolean;
  readonly goodsReceivedAt?: Date | null;
  readonly returnProofAt?: Date | null;
}): boolean {
  return facts.goodsNotExpected === true && !facts.goodsReceivedAt && !facts.returnProofAt;
}
