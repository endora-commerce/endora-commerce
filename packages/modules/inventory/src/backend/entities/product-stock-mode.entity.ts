import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * The products that count stock per variant (issue #3558). **No row means shared**: the product's
 * own stock serves every variant of it. The rule is stored, not derived from the variant rows of
 * `stock_levels`, so that it can be locked and so that a deleted variant's row does not decide it.
 * Written and read through `services/stock-scope.ts` only.
 */
@GlobalEntity()
@Entity({ tableName: 'inventory_per_variant_products' })
export class PerVariantProduct {
  [OptionalProps]?: 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  productId!: string;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
