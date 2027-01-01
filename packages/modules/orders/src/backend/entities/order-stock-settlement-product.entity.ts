import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * OrderStockSettlementProduct — what applying a settlement changed of one product (issue #3898),
 * added to by each batch that touched it, so the settlement's own row is not rewritten per batch.
 * Global, as its settlement is.
 */
@GlobalEntity()
@Entity({ tableName: 'order_stock_settlement_products' })
export class OrderStockSettlementProduct {
  @PrimaryKey({ type: 'uuid' })
  settlementId!: string;

  @PrimaryKey({ type: 'uuid' })
  productId!: string;

  /** Pieces taken off on hand. */
  @Property({ type: 'integer', default: 0 })
  onHandTaken: number = 0;

  /** Pieces no longer reserved. */
  @Property({ type: 'integer', default: 0 })
  reservedFreed: number = 0;

  /** How much more can be ordered. */
  @Property({ type: 'integer', default: 0 })
  orderableAdded: number = 0;
}
