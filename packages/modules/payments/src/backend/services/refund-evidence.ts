import type { EntityManager } from '@mikro-orm/postgresql';
import { refundStanding, type RefundRecordState } from '../domain/refund-claim.js';
import { Payment } from '../entities/payment.entity.js';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';

/** The payment statuses a refund is made against: the money was received. */
export const PAID_STATUSES: ReadonlyArray<Payment['status']> = ['paid', 'partially_refunded', 'refunded'];

export const LATEST_FIRST = { orderBy: { attemptNo: 'desc', createdAt: 'desc' } } as const;

/**
 * The order's refunds under other keys that count against `paid`: its own, and
 * those made while the order had no paid payment. Not those of another paid
 * payment, which are money of that one.
 */
export async function othersAgainst(
  em: EntityManager,
  paid: Payment,
  of: { orderId: string; idempotencyKey: string },
): Promise<PaymentRefundRecord[]> {
  const rows = await em.find(PaymentRefundRecord, { orderId: of.orderId, idempotencyKey: { $ne: of.idempotencyKey } });
  const otherPaid = await em.find(Payment, { orderId: of.orderId, id: { $ne: paid.id }, status: { $in: [...PAID_STATUSES] } });
  const elsewhere = new Set(otherPaid.map((p) => p.id));
  return rows.filter((r) => !r.paymentId || !elsewhere.has(r.paymentId));
}

export interface RefundStanding {
  state: RefundRecordState;
  /** Reported by the provider, and explained by no other refund. */
  reported: string;
  /** The provider's reference of the refund it reported last, when it can only be this one. */
  reference: string | null;
  /** Another refund of the payment is recorded as made on an operator's word alone. */
  otherStatedMade: boolean;
}

/** What became of a recorded refund, with what the provider has reported on its payment since (issue #2903). */
export async function readRefundStanding(em: EntityManager, record: PaymentRefundRecord): Promise<RefundStanding> {
  const paidOnes = await em.find(Payment, { orderId: record.orderId, status: { $in: [...PAID_STATUSES] } }, LATEST_FIRST);
  const paid = paidOnes.find((p) => p.id === record.paymentId) ?? paidOnes[0] ?? null;
  const others = paid ? await othersAgainst(em, paid, record) : [];
  const standing = refundStanding({
    record: {
      amount: record.amount,
      state: record.state,
      result: record.result ?? null,
      reportedElsewhere: record.reportedElsewhere ?? null,
    },
    refundedAmount: paid?.refundedAmount ?? null,
    others: others.map((r) => ({ amount: r.amount, state: r.state, result: r.result ?? null })),
  });
  const reference = others.length === 0 ? paid?.providerDetails?.['refundReference'] : null;
  return {
    ...standing,
    reference: typeof reference === 'string' ? reference : null,
    otherStatedMade: others.some((r) => r.state === 'issued' && r.result?.providerDetails?.['statedByOperator'] === true),
  };
}
