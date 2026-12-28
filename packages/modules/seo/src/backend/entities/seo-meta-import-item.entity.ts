import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';
import type { SeoMetaOverrideState } from '../commands/seo-meta-override.commands.js';

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/data-model.md` §3) — one override an SEO sheet
 * import changed: its whole state before and after, from which the import is undone. Deleted when
 * the import is no longer among the most recent.
 */
@GlobalEntity()
@Entity({ tableName: 'seo_meta_import_items' })
export class SeoMetaImportItem {
  [OptionalProps]?: 'id';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  importId!: string;

  /** The order of application, unique within the import; the undo pages by it. */
  @Property({ type: 'integer' })
  ordinal!: number;

  /** The override row's id, kept when the undo inserts it again. */
  @Property({ type: 'uuid' })
  overrideId!: string;

  @Property({ type: 'string', length: 32 })
  entityType!: 'category' | 'cms_page';

  @Property({ type: 'uuid' })
  entityId!: string;

  /** As the override spells it. */
  @Property({ type: 'string', length: 10 })
  locale!: string;

  /** `null` = the import created the override. */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true })
  before!: SeoMetaOverrideState | null;

  /** `null` = the import removed the override. */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true })
  after!: SeoMetaOverrideState | null;
}
