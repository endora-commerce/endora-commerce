import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';

/**
 * One version of a filter landing page — one language of it
 * (`specs/218-filter-landing-pages/data-model.md` §2). The page's channel and category are copied
 * here, immutable on the page, so the slug is unique per (channel, category, language) by an index
 * (FR-004, ruling OQ-1). Deleted with its page (`on delete cascade`).
 */
@GlobalEntity()
@Entity({ tableName: 'filter_landing_page_languages' })
export class FilterLandingPageLanguage {
  [OptionalProps]?: 'id' | 'metaDescription' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  filterLandingPageId!: string;

  @Property({ type: 'uuid' })
  salesChannelId!: string;

  @Property({ type: 'uuid' })
  categoryId!: string;

  /** In the channel's spelling; compared case-insensitively. */
  @Property({ type: 'string', length: 16 })
  languageCode!: string;

  /** Normalised (NFC, lower case) and in spec 214's key grammar. */
  @Property({ type: 'string', length: 160 })
  slug!: string;

  @Property({ type: 'string', length: 160 })
  title!: string;

  @Property({ type: 'string', length: 400, nullable: true })
  metaDescription: string | null = null;

  @Property({ type: 'string', length: 255 })
  heading!: string;

  /**
   * Page Builder document shown above the listing.
   *
   * Lazy, as `footerContent` is: a document may weigh `PAGE_BUILDER_CONTENT_MAX_BYTES`, and the list
   * reads versions in bulk. Only a read with `populate: ['introContent', 'footerContent']` selects them.
   */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true, lazy: true })
  introContent?: Record<string, unknown> | null;

  /** Page Builder document shown below the listing. */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true, lazy: true })
  footerContent?: Record<string, unknown> | null;

  /**
   * Moved by a change of the slug, the title, the description, the heading, either document, or
   * the page's filters or active flag — the sitemap entry's last modification.
   */
  @Property({ type: 'datetime' })
  contentChangedAt!: Date;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();

  @Property({ type: 'datetime' })
  updatedAt: Date = new Date();
}
