import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundRecordReadPort, PaymentRefundRecordView } from '@endora-commerce/contracts';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';
import { readRefundStanding, readReportedOnOtherPayments, statementOf } from './refund-evidence.js';

/** `paymentRefundRecordReadPort` — the refund ledger's row under one key (issue #2903). */
export class PaymentRefundRecordReadService implements PaymentRefundRecordReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findByIdempotencyKey(idempotencyKey: string): Promise<PaymentRefundRecordView | null> {
    const em = this.emFactory();
    const row = await em.findOne(PaymentRefundRecord, { idempotencyKey });
    if (!row) return null;
    const { state, reported, otherStatedMade, reportedAfterStatement, excess } = await readRefundStanding(em, row);
    const elsewhere = state === 'pending' ? await readReportedOnOtherPayments(em, row) : [];
    const statement = statementOf(row);
    return {
      amount: row.amount,
      currency: row.currency,
      state,
      reported,
      otherStatedMade,
      ...(reportedAfterStatement ? { reportedAfterStatement } : {}),
      ...(excess ? { excess: { refunded: Number(excess.refunded), accounted: Number(excess.accounted) } } : {}),
      askedAt: row.createdAt.toISOString(),
      ...(elsewhere.length > 0 ? { reportedOnOtherPayments: elsewhere } : {}),
      ...(statement ? { statement } : {}),
    };
  }
}
