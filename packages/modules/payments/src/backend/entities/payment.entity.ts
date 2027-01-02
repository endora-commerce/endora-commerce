import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

@GlobalEntity()
@Entity({ tableName: 'payments' })
export class Payment {
  [OptionalProps]?:
    | 'id'
    | 'createdAt'
    | 'updatedAt'
    | 'status'
    | 'paidAt'
    | 'externalReference'
    | 'providerDetails'
    | 'failureReason'
    | 'attemptNo'
    | 'gatewayUrl'
    | 'closedAt'
    | 'refundedAmount';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  orderId!: string;

  @Property({ type: 'uuid' })
  paymentMethodId!: string;

  @Property({ type: 'string', length: 32 })
  @Index()
  status:
    | 'awaiting_payment'
    | 'paid'
    | 'failed'
    | 'deferred'
    | 'refunded'
    | 'partially_refunded' = 'awaiting_payment';

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  amount!: string;

  /**
   * Cumulative amount refunded against this payment (feature 049). Kept in sync
   * with the gateway's authoritative total via the `charge.refunded` webhook.
   */
  @Property({ type: 'decimal', precision: 14, scale: 2 })
  refundedAmount: string = '0';

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({ type: 'datetime', nullable: true })
  paidAt?: Date | null;

  @Property({ type: 'string', length: 255, nullable: true })
  externalReference?: string | null;

  /** Adapter/PSP payload captured on receive_payment (feature 034). */
  @Property({ type: 'json', nullable: true })
  providerDetails?: Record<string, unknown> | null;

  /** Populated on a failure outcome. */
  @Property({ type: 'text', nullable: true })
  failureReason?: string | null;

  /** Retry sequence per order: 1 = first attempt. */
  @Property({ type: 'integer' })
  attemptNo: number = 1;

  /**
   * Where the gateway takes this attempt's payment, as its adapter answered it: the buyer who
   * left that page is sent back to it while the attempt is open. Whoever holds it may be able to
   * pay, so it goes to nobody but the buyer who may pay the order (`PaymentRetryService`): never
   * into a log, an audit entry, an event or an admin answer. Any write that ends the attempt
   * clears it, whichever service makes it.
   */
  @Property({
    type: 'text',
    nullable: true,
    hidden: true,
    onUpdate: (payment: Payment) => (payment.status === 'awaiting_payment' ? (payment.gatewayUrl ?? null) : null),
  })
  gatewayUrl?: string | null;

  /** When an operator closed the attempt with no result yet (issue #3807). Kept when it is paid after all. */
  @Property({ type: 'datetime', nullable: true })
  closedAt?: Date | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
