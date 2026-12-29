import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * The CMS pages one sales channel's footer links to, in the operator's order (issue #3044).
 *
 * `supportPageIds` null is no choice (the storefront keeps its default links), `[]` links no page.
 * No row reads as no choice at all. Written only by the `cms.footer_pages.update` Command, through
 * `CmsFooterPagesService`. Platform content, not tenant-scoped.
 */
@GlobalEntity()
@Entity({ tableName: 'cms_footer_pages' })
export class CmsFooterPages {
  [OptionalProps]?: 'supportPageIds' | 'version' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  salesChannelId!: string;

  @Property({ type: 'json', nullable: true })
  supportPageIds?: string[] | null;

  @Property({ type: 'json' })
  legalPageIds!: string[];

  @Property({ type: 'integer' })
  version: number = 1;

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
