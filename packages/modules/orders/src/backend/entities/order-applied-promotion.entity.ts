import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * Feature 045 / US2 — per-promotion discount breakdown carried from the cart
 * onto the placed order. The aggregate stays on `orders.discount_total`.
 *
 * Classified `@TransitivelyScoped('Order', 'orderId')` (issue #2537): its
 * parent is the order; `promotionId` names a global promotion and is not a
 * parent. The classification attaches no query filter, so the one read
 * (`order-response.ts`) runs on an order already loaded through its scoped read
 * and keys on that order's id only.
 */
@TransitivelyScoped('Order', 'orderId')
@Entity({ tableName: 'order_applied_promotions' })
export class OrderAppliedPromotion {
  [OptionalProps]?: 'id' | 'couponId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  orderId!: string;

  @Property({ type: 'uuid' })
  promotionId!: string;

  @Property({ type: 'uuid', nullable: true })
  couponId?: string | null;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  amount!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;
}
