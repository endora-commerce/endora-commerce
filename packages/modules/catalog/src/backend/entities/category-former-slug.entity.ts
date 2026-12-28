import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * CategoryFormerSlug — issue #3088. A Global key that was replaced, and the last category that had
 * it. Read by `category-former-slugs.ts` only: it says which category a stored slug means, and
 * nothing about what an address answers. A key that a category takes loses its row, and a deleted
 * category's rows go with it. Written by `CategoryUrlKeyService` alone, in the transaction of the change.
 * Platform-global, like `categories`.
 */
@GlobalEntity()
@Entity({ tableName: 'category_former_slugs' })
export class CategoryFormerSlug {
  [OptionalProps]?: 'replacedAt';

  @PrimaryKey({ type: 'string', length: 160 })
  slug!: string;

  @Property({ type: 'uuid' })
  categoryId!: string;

  @Property({ type: 'datetime' })
  replacedAt: Date = new Date();
}
