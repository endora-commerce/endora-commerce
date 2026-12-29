import { compareDecimals, moneyDifference, moneySum, totalLessLowered, type OrderAmountDue, type OrderReturnRefund, type PaymentRecord } from '@endora-commerce/contracts';
import { CAPTURED } from './refund-mark.js';

const positive = (amount: string): boolean => compareDecimals(amount, 0) > 0;

/**
 * Issue #3757 — what is left to pay for an order whose settled returns paid nothing out, and what the
 * customer paid above it: a payment opened before the return is still taken for the full total. `null`
 * when no return lowered anything.
 */
export function amountDueOf(input: {
  readonly total: string | number;
  /** What an operator recorded as given back outside the payments (issue #3765), oldest first. */
  readonly returns?: NonNullable<OrderAmountDue['overpaymentReturns']>;
  readonly payments: readonly Pick<PaymentRecord, 'status' | 'amount' | 'refundedAmount'>[];
  readonly refunds: readonly Pick<OrderReturnRefund, 'resolutionType' | 'amount' | 'settlementState' | 'amountDueLowered' | 'creditDebtLowered' | 'sentByHand'>[];
}): OrderAmountDue | null {
  const lowered = moneySum(input.refunds.map((refund) => refund.amountDueLowered ?? '0.00'));
  if (!positive(lowered)) return null;
  const due = totalLessLowered(input.total, input.refunds);

  const captured = input.payments.filter((payment) => CAPTURED.has(payment.status));
  const paid = moneySum(captured.map((payment) => payment.amount));
  // What went back through a payment beyond the refunds of later returns, which are refunds of what was due.
  // One that a person sends is on no payment (issue #3765).
  const returned = moneySum(
    input.refunds
      .filter((refund) => refund.resolutionType === 'refund' && refund.settlementState !== 'failed' && refund.amountDueLowered === undefined && !refund.sentByHand)
      .map((refund) => refund.amount),
  );
  const givenBack = moneyDifference(moneySum(captured.map((payment) => payment.refundedAmount)), returned);
  const over = moneyDifference(moneyDifference(paid, due), positive(givenBack) ? givenBack : '0.00');
  // A second payment of the order is not this return's to explain.
  const difference = compareDecimals(over, lowered) > 0 ? lowered : over;
  // A payment's own refund, made or reported after the record, has already taken its part of the
  // difference away, so a record counts only for the rest of it (issue #3765).
  const recorded = moneySum((input.returns ?? []).map((row) => row.amount));
  const returnedOutside = compareDecimals(recorded, difference) > 0 ? difference : recorded;
  const owed = moneyDifference(difference, returnedOutside);
  return {
    lowered: Number(lowered),
    due: Number(due),
    ...(positive(owed) ? { overpaid: { paid: Number(paid), owed: Number(owed) } } : {}),
    ...(positive(returnedOutside) ? { overpaymentReturned: Number(returnedOutside) } : {}),
    ...(input.returns?.length ? { overpaymentReturns: [...input.returns] } : {}),
  };
}
