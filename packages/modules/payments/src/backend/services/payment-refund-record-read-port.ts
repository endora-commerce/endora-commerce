import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundRecordReadPort, PaymentRefundRecordView } from '@endora-commerce/contracts';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';
import { readRefundStanding } from './refund-evidence.js';

/** `paymentRefundRecordReadPort` — the refund ledger's row under one key (issue #2903). */
export class PaymentRefundRecordReadService implements PaymentRefundRecordReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findByIdempotencyKey(idempotencyKey: string): Promise<PaymentRefundRecordView | null> {
    const em = this.emFactory();
    const row = await em.findOne(PaymentRefundRecord, { idempotencyKey });
    if (!row) return null;
    const { state, reported, otherStatedMade } = await readRefundStanding(em, row);
    return { amount: row.amount, currency: row.currency, state, reported, otherStatedMade };
  }
}
