import type { PaymentRefundResult } from '@endora-commerce/contracts';
import { compareDecimals, moneyDifference, moneySum } from '@endora-commerce/contracts';

/**
 * What a gateway refund may still ask of a payment, decided per idempotency
 * key before the gateway is called (issue #1630).
 *
 * Pure: the ledger reads the payment row under its lock, the record of the key
 * and the payment's other records, and hands them here. Amounts are the
 * two-place decimal strings the columns hold, compared exactly
 * (`money-decimal.ts`); a refund amount is never rounded to fit.
 */

/** The life of one key's refund: claimed, then answered by the gateway. */
export type RefundRecordState = 'pending' | 'issued' | 'pending_manual' | 'failed';

export interface RefundRecordView {
  amount: string;
  state: RefundRecordState;
  /** The gateway's answer, once there is one. */
  result: PaymentRefundResult | null;
}

export interface RefundClaimInput {
  /** What this refund asks for. */
  requested: number | string;
  /** The paid payment, read under its row lock; `null` when the order has none to cap against. */
  payment: { amount: string; refundedAmount: string } | null;
  /** This key's record, if the key was seen before. */
  record: RefundRecordView | null;
  /** The payment's records under every other key. */
  others: ReadonlyArray<RefundRecordView>;
}

export type RefundClaimDecision =
  /** A refund already made for this key: answer with what the gateway said, call nothing. */
  | { kind: 'replay'; result: PaymentRefundResult }
  /** This key was used for a different amount; refused. */
  | { kind: 'amount_changed'; recorded: string }
  /** A claim whose outcome is unknown: call the gateway again with the same key, uncapped. */
  | { kind: 'resume' }
  /** More than the payment can still refund; refused. */
  | {
      kind: 'exceeds';
      maximum: string;
      /** It would fit if the refunds nothing confirms had not been made (issue #3419). */
      heldByUnconfirmed: boolean;
    }
  /** Within the remainder: claim it and call the gateway. */
  | { kind: 'claim' };

/**
 * Whether it is confirmed that no money moved (issue #2903). An older version
 * stored any failure a gateway module reported as `failed`, a timeout included.
 */
export function confirmedNotMade(record: Pick<RefundRecordView, 'state' | 'result'>): boolean {
  return record.state === 'failed' && record.result?.nothingMoved === true;
}

export interface RefundEvidence {
  /** This refund's record. */
  record: Pick<RefundRecordView, 'amount' | 'state' | 'result'> & {
    reportedElsewhere: string | null;
    /** What was reported when an operator stated that it was not made (issue #3342); absent: nobody did. */
    reportedWhenStated?: string | null;
  };
  /** The provider's cumulative refunded total of the payment; `null` when the order has no paid payment. */
  refundedAmount: string | null;
  /** The payment's records under every other key. */
  others: ReadonlyArray<Pick<RefundRecordView, 'amount' | 'state' | 'result'> & { reportedWhenStated?: string | null }>;
}

/** Whether nothing confirms what became of a refund asked for: the gateway did not answer, or not definitely. */
export function isUnconfirmed(record: Pick<RefundRecordView, 'state' | 'result'>): boolean {
  return record.state === 'pending' || (record.state === 'failed' && !confirmedNotMade(record));
}

/**
 * What the provider reported refunded before a refund is asked for, beyond the
 * platform's own issued refunds: made in the provider's panel, say.
 */
export function reportedElsewhere(refundedAmount: string, others: RefundEvidence['others']): string {
  return notBelowZero(moneyDifference(refundedAmount, issuedTotal(others)));
}

/**
 * What became of a refund, the provider's own reports included (issue #2903).
 * Its webhook moves the payment's refunded total and names no record, and it can
 * come late or count one refund twice. So the total says that an unconfirmed
 * refund **was made** only when it can be no other's: the payment has no other
 * refund record, nothing was reported before this one was asked for, and the
 * total holds all of it. A record that did not keep the second is never taken
 * for made.
 *
 * `reported` is what the total holds beyond the earlier reports and the other
 * issued refunds: above zero on a refund that stays `pending`, the operator says
 * what it is.
 *
 * A report that comes after an operator stated that the refund was not made
 * goes before the statement (issue #3342): the refund is unconfirmed again.
 * Never made by itself, because the report names no refund.
 */
export function refundStanding(input: RefundEvidence): { state: RefundRecordState; reported: string; reportedAfterStatement?: true } {
  const { record, others } = input;
  const stated = confirmedNotMade(record) ? (record.reportedWhenStated ?? null) : null;
  if (!isUnconfirmed(record) && stated === null) return { state: record.state, reported: '0.00' };
  if (stated !== null) {
    const since = input.refundedAmount === null ? '0.00' : reportedBeyond(input.refundedAmount, [record.reportedElsewhere ?? '0.00', issuedTotal(others), stated]);
    return compareDecimals(since, 0) > 0 ? { state: 'pending', reported: since, reportedAfterStatement: true } : { state: record.state, reported: '0.00' };
  }
  if (input.refundedAmount === null) return { state: 'pending', reported: '0.00' };
  const reported = reportedBeyond(input.refundedAmount, [record.reportedElsewhere ?? '0.00', issuedTotal(others)]);
  const alone = others.length === 0 && record.reportedElsewhere !== null && compareDecimals(record.reportedElsewhere, 0) === 0;
  const made = alone && compareDecimals(reported, record.amount) >= 0;
  return { state: made ? 'issued' : 'pending', reported };
}

/**
 * What the provider reports refunded on the payment of a refund that was made,
 * beyond what the platform can account for (issue #3342); `null` when nothing.
 * Accounted for are this refund, every other that was made, may have been made
 * or is on the books to be paid by hand, and what was reported before this one
 * was asked for. A record that did not keep the last is never judged.
 */
export function excessReported(input: RefundEvidence): { refunded: string; accounted: string } | null {
  const { record, refundedAmount, others } = input;
  if (record.state !== 'issued' || refundedAmount === null || record.reportedElsewhere === null) return null;
  const known = others.filter((r) => !confirmedNotMade(r) || (r.reportedWhenStated ?? null) !== null);
  const accounted = moneySum([record.reportedElsewhere, record.amount, ...known.map((r) => r.amount)]);
  return compareDecimals(refundedAmount, accounted) > 0 ? { refunded: refundedAmount, accounted } : null;
}

/** Whether an operator stated that they paid the refund by hand, so no gateway made it. */
const paidByHand = (record: Pick<RefundRecordView, 'state' | 'result'>): boolean =>
  record.state === 'issued' && record.result?.providerDetails?.['paidByHand'] === true;

/**
 * How much of the provider's refunded total is refunds an operator stated they paid by hand (issue
 * #3819): the same money made or reported there too. It is what the total holds beyond the refunds
 * the gateway made and what was reported before, and at most what was paid by hand.
 */
export function reportedOfPaidByHand(
  refundedAmount: string,
  records: ReadonlyArray<Pick<RefundRecordView, 'amount' | 'state' | 'result'> & { reportedElsewhere: string | null }>,
): string {
  const byHand = records.filter(paidByHand);
  const before = byHand.map((r) => r.reportedElsewhere ?? '0.00').reduce((a, b) => (compareDecimals(a, b) < 0 ? b : a), '0.00');
  const reported = reportedBeyond(refundedAmount, [before, issuedTotal(records.filter((r) => !paidByHand(r)))]);
  const paid = moneySum(byHand.map((r) => r.amount));
  return compareDecimals(reported, paid) < 0 ? reported : paid;
}

const issuedTotal = (records: RefundEvidence['others']): string =>
  moneySum(records.filter((r) => r.state === 'issued').map((r) => r.amount));
const reportedBeyond = (refundedAmount: string, explained: readonly string[]): string =>
  notBelowZero(moneyDifference(refundedAmount, moneySum([...explained])));
const notBelowZero = (amount: string): string => (compareDecimals(amount, 0) < 0 ? '0.00' : amount);

/**
 * Whether a refund holds money against the payment: made, or possibly made. A
 * failure an older version stored without the gateway's word that nothing moved
 * is the second (issue #3419): it counts until somebody confirms the outcome.
 */
const holdsMoney = (record: Pick<RefundRecordView, 'state' | 'result'>): boolean =>
  record.state === 'issued' || isUnconfirmed(record);

/**
 * `amount − max(refundedAmount, Σ other issued and unconfirmed records)`, never
 * below zero.
 *
 * The maximum, not the sum: `refundedAmount` is the gateway's cumulative total
 * and already contains every refund it has reported — the records' included,
 * once the webhook has arrived. Before the webhook the records are the larger
 * figure; a refund made outside the platform (the gateway's dashboard) is only
 * in `refundedAmount`. A record confirmed as not made moved no money, and a
 * `pending_manual` one is a refund the gateway did not make.
 */
export function refundableRemainder(
  payment: { amount: string; refundedAmount: string },
  others: ReadonlyArray<RefundRecordView>,
): string {
  const claimed = moneySum(others.filter(holdsMoney).map((r) => r.amount));
  const spent = compareDecimals(claimed, payment.refundedAmount) > 0 ? claimed : payment.refundedAmount;
  const remainder = moneyDifference(payment.amount, spent);
  return notBelowZero(remainder);
}

export function decideRefundClaim(input: RefundClaimInput): RefundClaimDecision {
  const { record } = input;
  if (record && record.state !== 'failed') {
    if (compareDecimals(record.amount, input.requested) !== 0) {
      return { kind: 'amount_changed', recorded: record.amount };
    }
    if (record.state === 'pending') return { kind: 'resume' };
    return { kind: 'replay', result: record.result ?? { state: record.state } };
  }
  // No record, or a failed one: no money moved for this key, so it is capped
  // like a first request, at whatever amount it now asks for.
  if (!input.payment) return { kind: 'claim' };
  const maximum = refundableRemainder(input.payment, input.others);
  if (compareDecimals(input.requested, maximum) > 0) {
    const confirmed = refundableRemainder(input.payment, input.others.filter((r) => !isUnconfirmed(r)));
    return { kind: 'exceeds', maximum, heldByUnconfirmed: compareDecimals(input.requested, confirmed) <= 0 };
  }
  return { kind: 'claim' };
}
