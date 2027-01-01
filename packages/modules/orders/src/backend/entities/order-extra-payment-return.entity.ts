import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * Issue #3952 — an operator gave back, another way, the gateway's payment of an order that was marked as
 * paid by hand. It holds no sum, because none is known to be owed, and so it is no
 * `OrderOverpaymentReturn`: nothing that adds those up reads it. Withdrawn, never changed or deleted.
 *
 * The classification attaches no query filter: read it only by the id of an order loaded through its
 * own scoped read.
 */
@TransitivelyScoped('Order', 'orderId')
@Entity({ tableName: 'order_extra_payment_returns' })
export class OrderExtraPaymentReturn {
  [OptionalProps]?: 'id' | 'createdAt' | 'recordedByAdminUserId' | 'withdrawnAt' | 'withdrawnByAdminUserId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  orderId!: string;

  /** The payment of `payments` that was given back. */
  @Property({ type: 'uuid' })
  paymentId!: string;

  /** The day the money was given back, `YYYY-MM-DD`. */
  @Property({ type: 'date' })
  returnedOn!: string;

  @Property({ type: 'uuid', nullable: true })
  recordedByAdminUserId?: string | null;

  @Property({ type: 'timestamptz' })
  createdAt: Date = new Date();

  @Property({ type: 'timestamptz', nullable: true })
  withdrawnAt?: Date | null;

  @Property({ type: 'uuid', nullable: true })
  withdrawnByAdminUserId?: string | null;
}
