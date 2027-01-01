import {
  compareDecimals,
  moneyDifference,
  moneySum,
  paymentsCountedFor,
  refundedThroughPayments,
  refundsOutsidePayments,
  totalLessLowered,
  type OrderRefundMark,
  type OrderReturnRefund,
  type OrderReturnedQuantity,
  type PaymentRecord,
} from '@endora-commerce/contracts';
import { refundedBesideTheMark } from './paid-by-hand-too.js';
import { sentStatusCodes } from './sent-statuses.js';

/** The statuses in which the goods of an order have left the seller, as the lifecycle is seeded. */
const SENT = sentStatusCodes();

export const CAPTURED: ReadonlySet<PaymentRecord['status']> = new Set(['paid', 'partially_refunded', 'refunded']);

/**
 * Whether a payment record says that the whole payment went back. The order's
 * *refunded* status is then settlement's and not a mark an operator set: a full
 * refund on one attempt is what makes settlement write it.
 */
export function refundIsRecorded(payments: readonly Pick<PaymentRecord, 'status'>[]): boolean {
  return payments.some((payment) => payment.status === 'refunded');
}

export interface RefundMarkInput {
  readonly order: {
    readonly currency: string;
    readonly total: string | number;
    readonly status: string;
    readonly paymentStatus: string;
    readonly paymentKind: string | null;
    /** The order's first entry into a sent status (issue #3841); absent or `null` = none recorded. */
    readonly sentAt?: Date | null;
  };
  readonly lines: readonly { readonly id: string; readonly quantity: number }[];
  /** The order's payment attempts; empty with `payments` off. */
  readonly payments: readonly Pick<PaymentRecord, 'id' | 'status' | 'amount' | 'refundedAmount' | 'reportedOfPaidByHand' | 'receivedAfter'>[];
  /** What the order's settled returns refunded and took back; empty with `returns` off. */
  readonly refunds: readonly OrderReturnRefund[];
  readonly returned: readonly OrderReturnedQuantity[];
  /** Issue #3841 — `orders.stock.sent_status` and `completed`; the seeded pair when absent. */
  readonly sentStatuses?: ReadonlySet<string>;
  /** What an operator gave back of a payment above the lowered amount (`OrderAmountDue.overpaymentReturned`, issue #3765). */
  readonly overpaymentReturned?: number | undefined;
}

/**
 * The figures behind the *refunded* mark (issue #2904): what was received, what
 * is recorded as given back, what a return kept, and what the mark would say
 * was given back beyond that. Received and refunded are counted as an invoice
 * counts them (`invoices`, `invoice-paid.ts`), so the operator sees the amounts
 * the invoice will be judged by.
 */
export function refundMarkOf(input: RefundMarkInput): OrderRefundMark {
  const captured = paymentsCountedFor(input.payments, input.order.paymentStatus);
  const received =
    captured.length > 0
      ? moneySum(captured.map((payment) => payment.amount))
      : input.order.paymentStatus === 'paid' || input.order.paymentStatus === 'refunded'
        ? totalLessLowered(input.order.total, input.refunds)
        : '0.00';
  const refunded = moneySum([
    refundedThroughPayments(moneySum(captured.map((payment) => payment.refundedAmount)), moneySum(captured.map((payment) => payment.reportedOfPaidByHand ?? '0.00')), input.refunds),
    refundsOutsidePayments(input.refunds, input.order.paymentKind),
    input.overpaymentReturned ?? 0,
  ]);
  const left = moneyDifference(received, refunded);

  const otherByHand = input.order.paymentStatus === 'refunded' && refundedBesideTheMark(input.payments, input.refunds);

  const back = new Map<string, number>();
  for (const row of input.returned) back.set(row.orderItemId, (back.get(row.orderItemId) ?? 0) + row.quantity);
  const sent =
    (input.sentStatuses ?? SENT).has(input.order.status) || input.order.sentAt != null || input.returned.length > 0;

  return {
    currency: input.order.currency,
    received,
    refunded,
    // A refund that failed withheld nothing.
    keptDamages: moneySum(
      input.refunds.filter((refund) => refund.settlementState !== 'failed').map((refund) => refund.damages ?? '0.00'),
    ),
    keptFees: moneySum(input.returned.map((row) => row.retained ?? '0.00')),
    markAdds: compareDecimals(left, 0) > 0 ? left : '0.00',
    goodsKept: sent && input.lines.some((line) => (back.get(line.id) ?? 0) < line.quantity),
    withdrawable: otherByHand || (input.order.paymentStatus === 'refunded' && !refundIsRecorded(input.payments)),
    ...(otherByHand ? { otherPaymentByHand: true as const } : {}),
  };
}
