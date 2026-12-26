import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundRecordReadPort, PaymentRefundRecordView } from '@endora-commerce/contracts';
import { confirmedNotMade } from '../domain/refund-claim.js';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';

/** `paymentRefundRecordReadPort` — the refund ledger's row under one key (issue #2903). */
export class PaymentRefundRecordReadService implements PaymentRefundRecordReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findByIdempotencyKey(idempotencyKey: string): Promise<PaymentRefundRecordView | null> {
    const row = await this.emFactory().findOne(PaymentRefundRecord, { idempotencyKey });
    if (!row) return null;
    const unconfirmed = row.state === 'failed' && !confirmedNotMade({ state: row.state, result: row.result ?? null });
    return { amount: row.amount, currency: row.currency, state: unconfirmed ? 'pending' : row.state };
  }
}
