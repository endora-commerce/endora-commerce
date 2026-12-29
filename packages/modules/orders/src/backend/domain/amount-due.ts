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
  readonly payments: readonly Pick<PaymentRecord, 'status' | 'amount' | 'refundedAmount'>[];
  readonly refunds: readonly Pick<OrderReturnRefund, 'resolutionType' | 'amount' | 'settlementState' | 'amountDueLowered' | 'creditDebtLowered'>[];
}): OrderAmountDue | null {
  const lowered = moneySum(input.refunds.map((refund) => refund.amountDueLowered ?? '0.00'));
  if (!positive(lowered)) return null;
  const due = totalLessLowered(input.total, input.refunds);

  const captured = input.payments.filter((payment) => CAPTURED.has(payment.status));
  const paid = moneySum(captured.map((payment) => payment.amount));
  // What went back beyond the refunds of later returns, which are refunds of what was due.
  const returned = moneySum(
    input.refunds
      .filter((refund) => refund.resolutionType === 'refund' && refund.settlementState !== 'failed' && refund.amountDueLowered === undefined)
      .map((refund) => refund.amount),
  );
  const givenBack = moneyDifference(moneySum(captured.map((payment) => payment.refundedAmount)), returned);
  const over = moneyDifference(moneyDifference(paid, due), positive(givenBack) ? givenBack : '0.00');
  // A second payment of the order is not this return's to explain.
  const owed = compareDecimals(over, lowered) > 0 ? lowered : over;
  return {
    lowered: Number(lowered),
    due: Number(due),
    ...(positive(owed) ? { overpaid: { paid: Number(paid), owed: Number(owed) } } : {}),
  };
}
