import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { SeoMetaImportOutcomes, SeoMetaImportUndoStatus } from '@endora-commerce/contracts';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/data-model.md` §2) — one applied import of the
 * SEO metadata sheet: when, who, and its counts. What it changed is in `SeoMetaImportItem`, one row
 * per override; this row stays as history once those are purged.
 */
@GlobalEntity()
@Entity({ tableName: 'seo_meta_imports' })
export class SeoMetaImport {
  [OptionalProps]?: 'id' | 'createdAt' | 'fileName' | 'actorAdminUserId' | 'revertible' | 'undoStatus' | 'revertedAt';

  /** The import id, and the object id of its Commands. */
  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'datetime' })
  @Index()
  createdAt: Date = new Date();

  /** As the upload named it. */
  @Property({ type: 'string', length: 255, nullable: true })
  fileName: string | null = null;

  /** The administrator who imported; `null` for a system or API-key actor. */
  @Property({ type: 'uuid', nullable: true })
  actorAdminUserId: string | null = null;

  @Property({ type: 'json', columnType: 'jsonb' })
  counts!: SeoMetaImportOutcomes;

  /** `false` once an undo restored anything, or beyond the most recent imports kept for undo. */
  @Property({ type: 'boolean' })
  revertible: boolean = true;

  @Property({ type: 'string', length: 24 })
  undoStatus: SeoMetaImportUndoStatus = 'none';

  @Property({ type: 'datetime', nullable: true })
  revertedAt: Date | null = null;
}
