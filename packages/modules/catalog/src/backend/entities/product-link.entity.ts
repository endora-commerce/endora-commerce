import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

export type ProductLinkKind = 'related' | 'up_sell' | 'cross_sell';

/**
 * `specs/208-quote-line-editing/` R-5 — every kind a row may hold: the three public kinds and the
 * admin-only `accessory`. Only the admin HTTP surface reads or writes `accessory`; every other reader
 * filters through `PUBLIC_LINK_KINDS` (`services/public-link-kinds.ts`).
 */
export type StoredProductLinkKind = ProductLinkKind | 'accessory';

/**
 * ProductLink — directed link between two Products (feature 002 US4,
 * data-model.md §2.7). The link `kind` determines where it surfaces:
 *   - `related`  : "Related products" section on PDP
 *   - `up_sell`  : "You might also like" on PDP, and the cart up-sell strip
 *   - `cross_sell`: "You may also need" on PDP
 *   - `accessory`: admin-only, drives quote accessory suggestions; never on a
 *     storefront read (spec 208, FR-035)
 *
 * DB-level guarantees (migration 022): self-link rejected by CHECK
 * constraint; duplicate (source, target, kind) rejected by UNIQUE; both
 * sides cascade on product delete. Position is admin-curated per
 * (source_product_id, kind).
 */
@GlobalEntity()
@Entity({ tableName: 'product_links' })
export class ProductLink {
  [OptionalProps]?: 'id' | 'position' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  sourceProductId!: string;

  @Property({ type: 'uuid' })
  @Index()
  targetProductId!: string;

  @Property({ type: 'string', length: 16 })
  kind!: StoredProductLinkKind;

  @Property({ type: 'integer' })
  position: number = 0;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
