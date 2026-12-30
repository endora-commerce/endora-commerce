import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * Issue #3765 — an operator gave back, outside the platform, what a customer paid above the amount
 * their returns had lowered the order to. A record is withdrawn, never changed or deleted.
 *
 * The classification attaches no query filter: read it only by the id of an order loaded through its
 * own scoped read.
 */
@TransitivelyScoped('Order', 'orderId')
@Entity({ tableName: 'order_overpayment_returns' })
export class OrderOverpaymentReturn {
  [OptionalProps]?: 'id' | 'createdAt' | 'recordedByAdminUserId' | 'withdrawnAt' | 'withdrawnByAdminUserId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  orderId!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  amount!: string;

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
