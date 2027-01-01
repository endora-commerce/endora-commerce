import { compareDecimals, moneySum, type OrderReturnRefund, type OrderSecondPayment, type PaymentRecord } from '@endora-commerce/contracts';

type HandPayment = Pick<PaymentRecord, 'id' | 'status' | 'amount' | 'refundedAmount' | 'receivedAfter'>;
type GatewayRefund = Pick<OrderReturnRefund, 'resolutionType' | 'amount' | 'settlementState' | 'payout'>;

const byHand = (payment: Pick<PaymentRecord, 'receivedAfter'>): boolean => payment.receivedAfter === 'paid_by_hand';
const holdsMoney = (payment: HandPayment): boolean =>
  (payment.status === 'paid' || payment.status === 'partially_refunded') && compareDecimals(payment.amount, payment.refundedAmount) > 0;

/** The gateway's payment that arrived on an order marked as paid by hand, while money of it is still here (issue #3952). */
export function paymentBesideTheMark<P extends HandPayment>(payments: readonly P[]): P | undefined {
  return payments.find((payment) => byHand(payment) && holdsMoney(payment));
}

/**
 * Issue #3952 — whether the order is refunded only because the gateway gave back in full a payment that
 * arrived on an order marked as paid by hand. An operator may then say that the other payment is still
 * here. A refund that a return case made is none of it: the goods came back.
 */
export function refundedBesideTheMark(payments: readonly Omit<HandPayment, 'id'>[], refunds: readonly GatewayRefund[]): boolean {
  const refunded = payments.filter((payment) => payment.status === 'refunded');
  if (refunded.length === 0 || !refunded.every(byHand)) return false;
  const throughReturns = moneySum(
    refunds
      .filter((refund) => refund.resolutionType === 'refund' && refund.settlementState !== 'failed' && !refund.payout)
      .map((refund) => refund.amount),
  );
  return compareDecimals(moneySum(refunded.map((payment) => payment.refundedAmount)), throughReturns) > 0;
}

/**
 * What is said of an order that was marked as paid by hand and then paid through the gateway. Of the
 * gateway's money only: the mark holds no sum, so nothing is called owed. `null` once nothing is left to say.
 */
export function paidByHandTooOf(input: {
  readonly paymentStatus: string;
  readonly payments: readonly HandPayment[];
  readonly refunds: readonly GatewayRefund[];
  /** The records that are not withdrawn, oldest first. */
  readonly returns: readonly { readonly id: string; readonly paymentId: string; readonly returnedOn: string }[];
}): OrderSecondPayment['byHand'] | null {
  if (input.paymentStatus === 'refunded') {
    if (!refundedBesideTheMark(input.payments, input.refunds)) return null;
    const refunded = input.payments.filter((payment) => payment.status === 'refunded');
    return { paid: Number(moneySum(refunded.map((payment) => payment.amount))), state: 'refunded' };
  }
  const payment = paymentBesideTheMark(input.payments);
  if (!payment) return null;
  const returns = input.returns.filter((row) => row.paymentId === payment.id).map(({ id, returnedOn }) => ({ id, returnedOn }));
  return {
    paid: Number(payment.amount),
    state: returns.length > 0 ? 'returned' : 'open',
    ...(returns.length > 0 ? { returns } : {}),
  };
}
