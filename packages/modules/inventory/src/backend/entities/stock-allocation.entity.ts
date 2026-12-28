import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * StockAllocation — one row per `(orderItemId, warehouseId)` pair
 * persisted at order placement so admins can see fulfilment
 * provenance per line and so cancellation can release reservations
 * cleanly (released_at is non-null after release).
 *
 * `is_backorder = true` when the allocation was made against a
 * product with `backorder_enabled = true` and the chosen warehouse
 * could not satisfy the full quantity at order time.
 *
 * `stockLevelId` is the `stock_levels` row the pieces were reserved on, and
 * `variantId` the variant the line names (issue #3558): the two differ while a
 * product's variants share its stock. Both are null on an allocation made
 * before they were recorded; that one was reserved on the row of its line's own
 * (product, variant, warehouse).
 */
@GlobalEntity()
@Entity({ tableName: 'stock_allocations' })
@Unique({ properties: ['orderItemId', 'warehouseId'] })
export class StockAllocation {
  [OptionalProps]?: 'id' | 'createdAt' | 'releasedAt' | 'isBackorder' | 'stockLevelId' | 'variantId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  orderItemId!: string;

  @Property({ type: 'uuid' })
  @Index()
  warehouseId!: string;

  @Property({ type: 'uuid', nullable: true })
  @Index()
  stockLevelId?: string | null;

  @Property({ type: 'uuid', nullable: true })
  variantId?: string | null;

  @Property({ type: 'integer' })
  quantity!: number;

  @Property({ type: 'boolean' })
  isBackorder: boolean = false;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', nullable: true })
  releasedAt?: Date | null;
}
