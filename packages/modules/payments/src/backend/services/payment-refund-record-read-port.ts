import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundRecordReadPort, PaymentRefundRecordView } from '@endora-commerce/contracts';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';

/** `paymentRefundRecordReadPort` — the refund ledger's row under one key (issue #2903). */
export class PaymentRefundRecordReadService implements PaymentRefundRecordReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findByIdempotencyKey(idempotencyKey: string): Promise<PaymentRefundRecordView | null> {
    const row = await this.emFactory().findOne(PaymentRefundRecord, { idempotencyKey });
    return row ? { amount: row.amount, currency: row.currency, state: row.state } : null;
  }
}
