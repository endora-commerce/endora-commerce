import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { CanonicalLandingFilter } from '@endora-commerce/contracts';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';

/**
 * A filter landing page (`specs/218-filter-landing-pages/data-model.md` §1): on one sales channel,
 * a category and 1 – 8 attribute values. Platform configuration bound to a channel, matched before
 * any session exists, so platform-global (research R-15). The channel and the category are fixed
 * once created and referenced by id only (Principle I).
 */
@GlobalEntity()
@Entity({ tableName: 'filter_landing_pages' })
export class FilterLandingPage {
  [OptionalProps]?: 'id' | 'isActive' | 'position' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  salesChannelId!: string;

  @Property({ type: 'uuid' })
  categoryId!: string;

  @Property({ type: 'string', length: 64 })
  code!: string;

  /** Canonical order (`canonicalLandingFilters`): keys and values sorted by code point, values unique. */
  @Property({ type: 'json', columnType: 'jsonb' })
  filters!: CanonicalLandingFilter[];

  /** `landingFilterSignature(filters)` — unique per (channel, category), FR-003. */
  @Property({ type: 'string', length: 1024 })
  filterSignature!: string;

  @Property({ type: 'boolean' })
  isActive: boolean = true;

  /** Order within its category in "popular selections" (FR-016). */
  @Property({ type: 'integer' })
  position: number = 0;

  /** Optimistic concurrency: `expectedVersion` on update. */
  @Property({ type: 'integer' })
  version!: number;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();

  @Property({ type: 'datetime' })
  updatedAt: Date = new Date();
}
