import type { EntityManager } from '@mikro-orm/postgresql';
import { compareDecimals, type PaymentReadPort, type PaymentRecord } from '@endora-commerce/contracts';
import { reportedOfPaidByHand } from '../domain/refund-claim.js';
import { Payment } from '../entities/payment.entity.js';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';
import { PAID_STATUSES } from './refund-evidence.js';

/** On `providerDetails`: the payment arrived when the order was refunded or cancelled already (issue #3807), or marked as paid by hand (issue #3952). */
export const RECEIVED_AFTER_KEY = 'receivedAfter';

/**
 * The row-level read model `payments` publishes (feature 075, Phase P).
 *
 * Sixteen of this module's 35 inbound import sites are `em.findOne(Payment, …)`
 * — the same four lookups written out once per gateway, with each gateway
 * spelling "the latest attempt" slightly differently (`attemptNo` descending
 * in two, `createdAt` descending in the others). Publishing the read fixes
 * that ordering in one place: `attemptNo` first, `createdAt` as the tiebreak,
 * which is the ordering the attempt counter is maintained for.
 *
 * The money columns stay strings: they are `decimal(14,2)`, and every consumer
 * forwards the figure to a payment provider.
 *
 * `countByPaymentMethod` joined it for feature 075. It answers the one question
 * `payment_methods` had been asking of this module's table directly, in raw SQL
 * inside its delete Command — a boundary crossing that named no import
 * specifier and so compiled, returned rows and went unseen until
 * `check:module-boundary` learned to read a SQL statement.
 */
export class PaymentReadService implements PaymentReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findById(id: string): Promise<PaymentRecord | null> {
    const payment = await this.emFactory().findOne(Payment, { id });
    return payment ? toPaymentRecord(payment) : null;
  }

  async listByOrderId(orderId: string): Promise<PaymentRecord[]> {
    const em = this.emFactory();
    const payments = await em.find(
      Payment,
      { orderId },
      { orderBy: { attemptNo: 'desc', createdAt: 'desc' } },
    );
    const refunded = payments.filter((p) => PAID_STATUSES.includes(p.status) && compareDecimals(p.refundedAmount, 0) > 0);
    if (refunded.length === 0) return payments.map(toPaymentRecord);
    // Issue #3819 — a refund made while the order had no paid payment is money of its latest one.
    const paid = payments.filter((p) => PAID_STATUSES.includes(p.status));
    const records = await em.find(PaymentRefundRecord, { orderId });
    return payments.map((payment) => {
      const record = toPaymentRecord(payment);
      if (!refunded.includes(payment)) return record;
      const own = records.filter((r) => r.paymentId === payment.id || (payment === paid[0] && !paid.some((p) => p.id === r.paymentId)));
      const reported = reportedOfPaidByHand(
        payment.refundedAmount,
        own.map((r) => ({ amount: r.amount, state: r.state, result: r.result ?? null, reportedElsewhere: r.reportedElsewhere ?? null })),
      );
      return compareDecimals(reported, 0) > 0 ? { ...record, reportedOfPaidByHand: reported } : record;
    });
  }

  async findLatestForOrder(orderId: string): Promise<PaymentRecord | null> {
    const payment = await this.emFactory().findOne(
      Payment,
      { orderId },
      { orderBy: { attemptNo: 'desc', createdAt: 'desc' } },
    );
    return payment ? toPaymentRecord(payment) : null;
  }

  async findByExternalReference(externalReference: string): Promise<PaymentRecord | null> {
    const payment = await this.emFactory().findOne(
      Payment,
      { externalReference },
      { orderBy: { attemptNo: 'desc', createdAt: 'desc' } },
    );
    return payment ? toPaymentRecord(payment) : null;
  }

  async countByPaymentMethod(paymentMethodId: string): Promise<number> {
    return this.emFactory().count(Payment, { paymentMethodId });
  }
}

export function toPaymentRecord(payment: Payment): PaymentRecord {
  const after = payment.providerDetails?.[RECEIVED_AFTER_KEY];
  return {
    id: payment.id,
    orderId: payment.orderId,
    paymentMethodId: payment.paymentMethodId,
    status: payment.status,
    amount: payment.amount,
    refundedAmount: payment.refundedAmount,
    currency: payment.currency,
    paidAt: payment.paidAt ?? null,
    externalReference: payment.externalReference ?? null,
    providerDetails: payment.providerDetails ?? null,
    failureReason: payment.failureReason ?? null,
    attemptNo: payment.attemptNo,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
    ...(after === 'refund' || after === 'cancellation' || after === 'paid_by_hand' ? { receivedAfter: after } : {}),
  };
}
