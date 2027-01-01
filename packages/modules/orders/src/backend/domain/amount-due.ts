import { compareDecimals, moneyDifference, moneySum, refundedThroughPayments, totalLessLowered, type OrderAmountDue, type OrderReturnRefund, type OrderSecondPayment, type PaymentRecord } from '@endora-commerce/contracts';
import { CAPTURED } from './refund-mark.js';

const positive = (amount: string): boolean => compareDecimals(amount, 0) > 0;
const atLeastZero = (amount: string): string => (positive(amount) ? amount : '0.00');
const smaller = (a: string, b: string): string => (compareDecimals(a, b) > 0 ? b : a);

interface AmountDueInput {
  readonly total: string | number;
  /** What an operator recorded as given back outside the payments (issue #3765), oldest first. */
  readonly returns?: NonNullable<OrderAmountDue['overpaymentReturns']>;
  readonly payments: readonly Pick<PaymentRecord, 'status' | 'amount' | 'refundedAmount' | 'reportedOfPaidByHand' | 'receivedAfter'>[];
  readonly refunds: readonly Pick<OrderReturnRefund, 'resolutionType' | 'amount' | 'settlementState' | 'amountDueLowered' | 'creditDebtLowered' | 'payout'>[];
}

/**
 * Issue #3757 — what is left to pay for an order whose settled returns paid nothing out, and what the
 * customer paid above it: a payment opened before the return is still taken for the full total. `null`
 * when no return lowered anything.
 */
export function amountDueOf(input: AmountDueInput): OrderAmountDue | null {
  const lowered = moneySum(input.refunds.map((refund) => refund.amountDueLowered ?? '0.00'));
  if (!positive(lowered)) return null;
  // One that arrived after the order had ended is owed as a whole: `secondPaymentOf` says it.
  const { due, paid, over } = positionOf({ ...input, payments: input.payments.filter((payment) => !arrivedAfterTheEnd(payment)) });
  // A second payment of the order is not this return's to explain.
  const difference = smaller(over, lowered);
  // A payment's own refund, made or reported after the record, has already taken its part of the
  // difference away, so a record counts only for the rest of it (issue #3765).
  const recorded = moneySum((input.returns ?? []).map((row) => row.amount));
  const returnedOutside = smaller(recorded, difference);
  const owed = moneyDifference(difference, returnedOutside);
  return {
    lowered: Number(lowered),
    due: Number(due),
    ...(positive(owed) ? { overpaid: { paid: Number(paid), owed: Number(owed) } } : {}),
    ...(positive(returnedOutside) ? { overpaymentReturned: Number(returnedOutside) } : {}),
    ...(input.returns?.length ? { overpaymentReturns: [...input.returns] } : {}),
  };
}

/**
 * Issue #3807 — the rest of what the customer paid above the order, when more than one payment paid it:
 * the part `amountDueOf` leaves out. A record of money given back by hand covers what a return lowered
 * first, and this with what is left of it. An order marked as refunded had everything given back that
 * it had then, and a cancelled one takes no more money: only a payment that arrived later is owed. `null` for an order that at most one payment paid.
 */
export function secondPaymentOf(input: AmountDueInput & { readonly paymentStatus: string; readonly returnedSince?: string }): OrderSecondPayment | null {
  if (input.paymentStatus === 'refunded' || input.payments.some(arrivedAfterTheEnd)) return paidAfterTheEnd(input);
  if (input.payments.filter((payment) => CAPTURED.has(payment.status)).length < 2) return null;
  const { due, paid, over } = positionOf(input);
  const lowered = moneySum(input.refunds.map((refund) => refund.amountDueLowered ?? '0.00'));
  const ofReturns = smaller(atLeastZero(over), lowered);
  const rest = moneyDifference(atLeastZero(over), ofReturns);
  const recorded = atLeastZero(moneyDifference(moneySum((input.returns ?? []).map((row) => row.amount)), ofReturns));
  const returnedOutside = smaller(recorded, rest);
  const owed = moneyDifference(rest, returnedOutside);
  if (!positive(owed) && !input.returns?.length) return null;
  return {
    paid: Number(paid),
    due: Number(due),
    ...(positive(owed) ? { owed: Number(owed) } : {}),
    ...(positive(returnedOutside) ? { returnedOutside: Number(returnedOutside) } : {}),
    ...(input.returns?.length ? { returns: [...input.returns] } : {}),
  };
}

/** The payments that arrived after the order's refund or cancellation. `returnedSince`: what was recorded as given back by hand after the first of them. */
function paidAfterTheEnd(input: AmountDueInput & { readonly returnedSince?: string }): OrderSecondPayment | null {
  const late = input.payments.filter((payment) => arrivedAfterTheEnd(payment) && CAPTURED.has(payment.status));
  const after = late[0]?.receivedAfter;
  if (!after || after === 'paid_by_hand') return null;
  const held = atLeastZero(moneyDifference(moneySum(late.map((payment) => payment.amount)), moneySum(late.map((payment) => payment.refundedAmount))));
  const returnedOutside = smaller(input.returnedSince ?? '0.00', held);
  const owed = moneyDifference(held, returnedOutside);
  if (!positive(owed) && !input.returns?.length) return null;
  return {
    paid: Number(moneySum(late.map((payment) => payment.amount))),
    due: 0,
    receivedAfter: after,
    ...(positive(owed) ? { owed: Number(owed) } : {}),
    ...(positive(returnedOutside) ? { returnedOutside: Number(returnedOutside) } : {}),
    ...(input.returns?.length ? { returns: [...input.returns] } : {}),
  };
}

/** Issue #3952 — not one that arrived on an order marked as paid by hand: nothing of that is known to be owed. */
const arrivedAfterTheEnd = (payment: Pick<PaymentRecord, 'receivedAfter'>): boolean =>
  payment.receivedAfter === 'refund' || payment.receivedAfter === 'cancellation';

/** What the order comes to after its returns, what its payments came to, and how much more was kept of them. */
function positionOf(input: AmountDueInput): { due: string; paid: string; over: string } {
  const due = totalLessLowered(input.total, input.refunds);

  const captured = input.payments.filter((payment) => CAPTURED.has(payment.status));
  const paid = moneySum(captured.map((payment) => payment.amount));
  // What went back through a payment beyond the refunds of later returns, which are refunds of what was due.
  // One that a person sends is on no payment (issue #3765), also when the provider reports it (issue #3819).
  const returned = moneySum(
    input.refunds
      .filter((refund) => refund.resolutionType === 'refund' && refund.settlementState !== 'failed' && refund.amountDueLowered === undefined && !refund.payout)
      .map((refund) => refund.amount),
  );
  const reported = moneySum(captured.map((payment) => payment.reportedOfPaidByHand ?? '0.00'));
  const givenBack = moneyDifference(refundedThroughPayments(moneySum(captured.map((payment) => payment.refundedAmount)), reported, input.refunds), returned);
  const over = moneyDifference(moneyDifference(paid, due), atLeastZero(givenBack));
  return { due, paid, over };
}
