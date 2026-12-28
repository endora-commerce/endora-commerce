import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * StockLevel — onHand + reserved counters per
 * `(productId, variantId?, warehouseId)` triplet (feature 010).
 *
 * The unique-key shape changed in migration 030: previously the index
 * was on `(product_id, variant_id_bucket)`, now it includes
 * `warehouse_id` so multiple warehouses can hold the same product.
 * The partial-unique index lives in migration 030 (Postgres `coalesce`
 * trick on the variant column); this entity does not declare a
 * database-level unique constraint.
 */
@GlobalEntity()
@Entity({ tableName: 'stock_levels' })
export class StockLevel {
  [OptionalProps]?: 'id' | 'createdAt' | 'updatedAt' | 'variantId' | 'reserved' | 'retiredAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  productId!: string;

  @Property({ type: 'uuid', nullable: true })
  variantId?: string | null;

  @Property({ type: 'uuid' })
  @Index()
  warehouseId!: string;

  @Property({ type: 'integer' })
  onHand!: number;

  @Property({ type: 'integer' })
  reserved: number = 0;

  /** When the row's variant was deleted. The row then counts nowhere, and can still be released (issue #3558). */
  @Property({ type: 'datetime', nullable: true })
  retiredAt?: Date | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
