import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import type { PaymentRefundResult } from '@endora-commerce/contracts';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';
import type { RefundRecordState } from '../domain/refund-claim.js';

/**
 * One gateway refund, by its idempotency key (issue #1630).
 *
 * Written `pending` by `PaymentRefundProvider` before the gateway is called,
 * with the payment row locked, and given the gateway's answer afterwards. A
 * second request with the same key is answered from this row: an issued
 * refund is replayed, a pending one is asked for again with the same key, and
 * a failed one is capped again like a first request. A failure nothing confirms
 * stays `pending` (issue #2903); a version before that stored it as `failed`,
 * without `result.nothingMoved`.
 *
 * Classified as the payment it belongs to is: `Payment` is `@GlobalEntity()`.
 */
@GlobalEntity()
@Entity({ tableName: 'payment_refund_records' })
export class PaymentRefundRecord {
  [OptionalProps]?: 'id' | 'paymentId' | 'createdAt' | 'updatedAt' | 'result' | 'reportedElsewhere';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** The payment it is claimed against; `null` when the order has no payment row (issue #2903). */
  @Property({ type: 'uuid', nullable: true })
  @Index()
  paymentId?: string | null = null;

  @Property({ type: 'uuid' })
  @Index()
  orderId!: string;

  /** The caller's key — a return settlement passes its return case id. */
  @Property({ type: 'string', length: 255 })
  @Unique()
  idempotencyKey!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  amount!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({ type: 'string', length: 32 })
  state!: RefundRecordState;

  /**
   * What the provider had reported on the payment when this refund was asked for,
   * beyond the platform's other refunds. `null`: recorded before that was kept.
   */
  @Property({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  reportedElsewhere?: string | null;

  /** The gateway's answer, replayed to a retry. Absent while `pending`. */
  @Property({ type: 'json', nullable: true })
  result?: PaymentRefundResult | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
