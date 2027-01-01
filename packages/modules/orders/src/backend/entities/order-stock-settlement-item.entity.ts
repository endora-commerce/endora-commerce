import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';
import type {
  SentStockSettlementOutcome,
  SentStockSettlementReason,
  SentStockSettlementState,
} from '@endora-commerce/mod-inventory/ports';

/**
 * OrderStockSettlementItem — one open allocation a settlement's preview classified (issue #3898):
 * the ids of what it settles, the pieces, what settling does with it and why, and where that stands.
 * The items are the stored preview, and the progress an interrupted apply resumes from.
 *
 * Global, as its settlement is. `orderId` names the order whose allocation it is, and nothing of the
 * order's is copied here.
 */
@GlobalEntity()
@Entity({ tableName: 'order_stock_settlement_items' })
@Unique({ name: 'order_stock_settlement_items_settlement_allocation_unique', properties: ['settlementId', 'allocationId'] })
@Index({ name: 'order_stock_settlement_items_settlement_outcome_index', properties: ['settlementId', 'outcome'] })
@Index({ name: 'order_stock_settlement_items_order_id_index', properties: ['orderId'] })
export class OrderStockSettlementItem {
  [OptionalProps]?: 'id' | 'variantId' | 'countedLevelId' | 'reservedLevelId' | 'state' | 'confirmedAt' | 'listedReason' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  settlementId!: string;

  /** `inventory`'s `stock_allocations` row. */
  @Property({ type: 'uuid' })
  allocationId!: string;

  @Property({ type: 'uuid' })
  orderId!: string;

  @Property({ type: 'uuid' })
  orderItemId!: string;

  @Property({ type: 'uuid' })
  productId!: string;

  /** The order line's variant. */
  @Property({ type: 'uuid', nullable: true })
  variantId?: string | null = null;

  @Property({ type: 'uuid' })
  warehouseId!: string;

  /** The pieces the allocation holds. */
  /** The `stock_levels` row `on_hand` comes off; `null` when it was missing. */
  @Property({ type: 'uuid', nullable: true })
  countedLevelId?: string | null = null;

  /** The row `reserved` comes off; `null` when it was missing. */
  @Property({ type: 'uuid', nullable: true })
  reservedLevelId?: string | null = null;

  @Property({ type: 'integer' })
  units!: number;

  @Property({ type: 'text' })
  outcome!: SentStockSettlementOutcome;

  @Property({ type: 'text' })
  reason!: SentStockSettlementReason;

  @Property({ type: 'text' })
  state: SentStockSettlementState = 'pending';

  /** When the operator confirmed this listed item as a free (`operator_confirmed`); `null` otherwise. */
  @Property({ type: 'datetime', nullable: true })
  confirmedAt?: Date | null = null;

  /** The reason this item was listed for, kept when the operator confirmed it; `null` otherwise. */
  @Property({ type: 'text', nullable: true })
  listedReason?: SentStockSettlementReason | null = null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
