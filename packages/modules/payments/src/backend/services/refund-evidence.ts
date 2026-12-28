import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundRecordView } from '@endora-commerce/contracts';
import { compareDecimals } from '@endora-commerce/contracts';
import { excessReported, refundStanding, reportedElsewhere, type RefundRecordState } from '../domain/refund-claim.js';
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

/** What is kept of a statement on its record; `reason` is `null` once the customer's data was erased. */
export interface RecordedStatement {
  by: string | null;
  at: string;
  reason: string | null;
}

/** What an operator stated of the refund with a reason (issue #3419); `null` when nobody did. */
export function statementOf(record: Pick<PaymentRefundRecord, 'result'>): PaymentRefundRecordView['statement'] | null {
  const details = record.result?.providerDetails;
  const stated = details?.['statement'] as RecordedStatement | undefined;
  if (!stated) return null;
  return {
    ...stated,
    ...(record.result?.externalReference ? { externalReference: record.result.externalReference } : {}),
    ...(typeof details?.['refundedOn'] === 'string' ? { refundedOn: details['refundedOn'] } : {}),
  };
}

/**
 * What the provider reported on the order's other paid payments that none of their own refunds
 * explains (issue #3419). An unconfirmed one explains it when the report can be no other's.
 */
export async function readReportedOnOtherPayments(
  em: EntityManager,
  record: PaymentRefundRecord,
): Promise<Array<{ amount: number; currency: string }>> {
  const paid = await em.find(Payment, { orderId: record.orderId, status: { $in: [...PAID_STATUSES] } }, LATEST_FIRST);
  // As the standing reads it: a refund of no paid payment is measured against the latest one.
  const own = paid.find((p) => p.id === record.paymentId) ?? paid[0];
  const rows = await em.find(PaymentRefundRecord, { orderId: record.orderId });
  const views = await Promise.all(
    rows.map(async (r) => ({
      paymentId: r.paymentId,
      amount: r.amount,
      state: (await readRefundStanding(em, r)).state,
      result: r.result ?? null,
    })),
  );
  return paid
    .filter((p) => p !== own)
    .map((p) => ({
      amount: reportedElsewhere(
        p.refundedAmount,
        views.filter((r) => r.paymentId === p.id),
      ),
      currency: p.currency,
    }))
    .filter((p) => compareDecimals(p.amount, 0) > 0)
    .map((p) => ({ amount: Number(p.amount), currency: p.currency }));
}

/** What the provider had reported of the refund when an operator stated that it was not made; `null`: nobody did. */
export function reportedWhenStated(record: Pick<PaymentRefundRecord, 'result'>): string | null {
  const amount = record.result?.providerDetails?.['reportedWhenStated'];
  return typeof amount === 'string' ? amount : null;
}

export interface RefundStanding {
  state: RefundRecordState;
  /** Reported by the provider, and explained by no other refund. */
  reported: string;
  /** The provider's reference of the refund it reported last, when it can only be this one. */
  reference: string | null;
  /** Another refund of the payment is recorded as made on an operator's word alone. */
  otherStatedMade: boolean;
  /** The report came after an operator stated that the refund was not made (issue #3342). */
  reportedAfterStatement?: true;
  /** What the provider reports beyond what the platform accounts for, on a refund that was made (issue #3342). */
  excess: { refunded: string; accounted: string } | null;
}

/** What became of a recorded refund, with what the provider has reported on its payment since (issue #2903). */
export async function readRefundStanding(em: EntityManager, record: PaymentRefundRecord): Promise<RefundStanding> {
  const paidOnes = await em.find(Payment, { orderId: record.orderId, status: { $in: [...PAID_STATUSES] } }, LATEST_FIRST);
  const paid = paidOnes.find((p) => p.id === record.paymentId) ?? paidOnes[0] ?? null;
  const others = paid ? await othersAgainst(em, paid, record) : [];
  const evidence = {
    record: {
      amount: record.amount,
      state: record.state,
      result: record.result ?? null,
      reportedElsewhere: record.reportedElsewhere ?? null,
      reportedWhenStated: reportedWhenStated(record),
    },
    refundedAmount: paid?.refundedAmount ?? null,
    others: others.map((r) => ({ amount: r.amount, state: r.state, result: r.result ?? null, reportedWhenStated: reportedWhenStated(r) })),
  };
  const reference = others.length === 0 ? paid?.providerDetails?.['refundReference'] : null;
  return {
    ...refundStanding(evidence),
    excess: excessReported(evidence),
    reference: typeof reference === 'string' ? reference : null,
    otherStatedMade: others.some((r) => r.state === 'issued' && r.result?.providerDetails?.['statedByOperator'] === true),
  };
}
