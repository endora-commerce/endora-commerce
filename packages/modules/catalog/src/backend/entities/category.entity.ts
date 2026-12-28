import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import type { CategoryContentEnvelope } from '@endora-commerce/contracts';
import { randomUUID } from 'crypto';

/**
 * Category — hierarchical node in the catalog tree.
 * `parentCategoryId` is null for roots.
 *
 * Feature 214 — `slug` is the category's **Global URL key**, unique among live
 * categories (`categories_slug_live_unique`); its Channel and Channel × language
 * keys are `category_url_keys` rows (`CategoryUrlKey`). The one writer of both
 * is `CategoryUrlKeyService`; nothing else assigns `slug`.
 */
@GlobalEntity()
@Entity({ tableName: 'categories' })
export class Category {
  [OptionalProps]?:
    | 'customFieldValues'
    | 'id'
    | 'createdAt'
    | 'updatedAt'
    | 'parentCategoryId'
    | 'sortOrder'
    | 'metaTitleOverride'
    | 'metaDescriptionOverride'
    | 'deletedAt'
    | 'isActive'
    | 'inventoryThresholdHigh'
    | 'inventoryThresholdMedium'
    | 'inventoryThresholdLow'
    | 'mainImageAssetId'
    | 'content';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid', nullable: true })
  @Index()
  parentCategoryId?: string | null;

  @Property({ type: 'json' })
  name!: Record<string, string>;

  @Property({ type: 'string', length: 160 })
  @Index()
  slug!: string;

  @Property({ type: 'integer' })
  sortOrder: number = 0;

  @Property({ type: 'json', nullable: true })
  metaTitleOverride?: Record<string, string> | null;

  @Property({ type: 'json', nullable: true })
  metaDescriptionOverride?: Record<string, string> | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();

  // Feature 055 — Custom Fields Layer value bag (inherits host tenant scope).
  @Property({ type: 'json' })
  customFieldValues: Record<string, unknown> = {};

  @Property({ type: 'datetime', nullable: true })
  deletedAt?: Date | null;

  // Feature 068 — activation switch. `false` hides the category from every
  // customer-facing read (tree, PLP narrowing, PDP projection, megamenu,
  // search index, sitemap, meta tags) while leaving it in the admin tree.
  // Orthogonal to `deletedAt` (removed) and to sales-channel membership.
  @Property({ type: 'boolean' })
  isActive: boolean = true;

  // Inventory module (feature 010) — display-band thresholds at the
  // category level. The threshold-resolver consults these BEFORE
  // falling back to the global `inventory_thresholds` row (FR-017).
  @Property({ type: 'integer', nullable: true })
  inventoryThresholdHigh?: number | null;

  @Property({ type: 'integer', nullable: true })
  inventoryThresholdMedium?: number | null;

  @Property({ type: 'integer', nullable: true })
  inventoryThresholdLow?: number | null;

  // Assets Library (feature 013 / US5) — Main Image asset reference
  // rendered on the storefront category landing page.
  @Property({ type: 'uuid', nullable: true })
  @Index()
  mainImageAssetId?: string | null;

  // Category page content — one Page Builder document per language, rendered
  // above the product grid of the storefront category page. `null` when the
  // operator authored none.
  //
  // `lazy`, and that is load-bearing: this entity is read in bulk by the
  // category tree, the admin list and every port that walks the hierarchy,
  // and a document may weigh up to `CATEGORY_CONTENT_MAX_BYTES`. A lazy scalar
  // is left out of every `select` that does not `populate: ['content']`, so
  // only the two reads that want the document pay for it.
  @Property({ type: 'json', nullable: true, lazy: true })
  content?: CategoryContentEnvelope | null;
}
