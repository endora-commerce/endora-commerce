import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * ProductFormerSlug — issue #3088. A Global key that was replaced, and the last product that had
 * it. Read and written by `product-former-slugs.ts` only: it says which product a stored slug
 * means, and nothing about what an address answers. A key that a product takes loses its row, and a
 * deleted product's rows go with it. Platform-global, like `products`.
 */
@GlobalEntity()
@Entity({ tableName: 'product_former_slugs' })
export class ProductFormerSlug {
  [OptionalProps]?: 'replacedAt';

  @PrimaryKey({ type: 'string', length: 160 })
  slug!: string;

  @Property({ type: 'uuid' })
  productId!: string;

  @Property({ type: 'datetime' })
  replacedAt: Date = new Date();
}
