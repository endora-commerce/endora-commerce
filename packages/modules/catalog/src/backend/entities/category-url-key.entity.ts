import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * CategoryUrlKey — feature 214 (`specs/214-category-url-keys/data-model.md` §2–§3).
 *
 * A category's URL key at one sales channel (`languageCode` `null` — the **Channel key**) or at one
 * sales channel × language (the **Channel × language key**). The **Global key** stays
 * `categories.slug`. The effective key at (C, L) is the C × L row, else the C row, else the slug.
 *
 * Invariants, held by the one writer, `CategoryUrlKeyService` (research R-3, R-7):
 * - **I-1** a key text is at most one live category's key row per channel, across all the channel's
 *   languages — the exclusion constraint `category_url_keys_one_category_per_channel_key`;
 * - **I-2** a Global key equals no other live category's Global key (`categories_slug_live_unique`)
 *   and no other live category's key row on any channel;
 * - **I-3** a key row equals no other live category's Global key;
 * - **I-4** keys are NFC, lower case and inside the slug grammar, at most 160 characters.
 *
 * Constraints are raw SQL in the migration: no `@Unique` here (the product precedent). A row whose
 * language the channel no longer offers stays ("No longer applies") and keeps reserving its key;
 * the delete Command removes a deleted category's rows. Platform-global, like `categories` and
 * `product_url_keys`: an address belongs to a sales channel, not an organisation (research R-15).
 */
@GlobalEntity()
@Entity({ tableName: 'category_url_keys' })
export class CategoryUrlKey {
  [OptionalProps]?: 'createdAt' | 'updatedAt' | 'languageCode';

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid' })
  categoryId!: string;

  @Property({ type: 'uuid', fieldName: 'sales_channel_id' })
  salesChannelId!: string;

  /** `null` = the Channel key; else the Channel × language key, in the channel's spelling. */
  @Property({ type: 'string', length: 16, nullable: true })
  languageCode: string | null = null;

  @Property({ type: 'string', length: 160 })
  key!: string;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
