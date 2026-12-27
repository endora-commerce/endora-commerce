import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * A saved filter of the price-book list (issue #408), the feature-147 model: an
 * administrator's own row, optionally shared. Unique per owner on
 * `lower(name)`, by an index the migration creates. A per-administrator row
 * that holds filter values and no price book, so it is `@GlobalEntity`: the
 * list it is applied to is read under the applier's own scope.
 */
@GlobalEntity()
@Entity({ tableName: 'price_book_list_saved_views' })
export class PriceBookListSavedView {
  [OptionalProps]?: 'id' | 'shared' | 'filters' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  ownerAdminUserId!: string;

  /** Stored trimmed, 1–160 characters. */
  @Property({ type: 'string', length: 160 })
  name!: string;

  @Property({ type: 'boolean' })
  shared: boolean = false;

  /** The list's address parameters (`type`, `status`, `currency`, …). At most 8 KB (a database check). */
  @Property({ type: 'json' })
  filters: Record<string, unknown> = {};

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
