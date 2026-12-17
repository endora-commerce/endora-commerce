import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';

/**
 * One applied CSV import (`specs/213-url-redirects/data-model.md` §3): its counts and the
 * pre-state of the rules it updated or deleted, for the whole-import undo. The actor is in the
 * audit entry of the `url_redirect.import` Command.
 */
@GlobalEntity()
@Entity({ tableName: 'url_redirect_imports' })
export class UrlRedirectImport {
  [OptionalProps]?: 'id' | 'createdCount' | 'updatedCount' | 'deletedCount' | 'unchangedCount' | 'preState' | 'revertedAt' | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 255 })
  fileName!: string;

  @Property({ type: 'integer' })
  createdCount: number = 0;

  @Property({ type: 'integer' })
  updatedCount: number = 0;

  @Property({ type: 'integer' })
  deletedCount: number = 0;

  @Property({ type: 'integer' })
  unchangedCount: number = 0;

  /** The full rows the import updated or deleted, as they were; cleared after 180 days. */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true })
  preState: unknown = null;

  @Property({ type: 'datetime', nullable: true })
  revertedAt: Date | null = null;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();
}
