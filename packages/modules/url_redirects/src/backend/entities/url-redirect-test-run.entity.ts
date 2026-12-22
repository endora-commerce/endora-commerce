import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';

/**
 * One **live** tester run (`specs/213-url-redirects/data-model.md` §5). A simulate run persists
 * nothing (research R-9).
 */
@GlobalEntity()
@Entity({ tableName: 'url_redirect_test_runs' })
export class UrlRedirectTestRun {
  [OptionalProps]?: 'id' | 'total' | 'passed' | 'failed' | 'errored' | 'createdAt' | 'finishedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** The channel whose own origin decides `baseKind`. */
  @Property({ type: 'uuid' })
  salesChannelId!: string;

  @Property({ type: 'string', length: 512 })
  baseUrl!: string;

  @Property({ type: 'string', length: 12 })
  baseKind!: 'own_origin' | 'allow_listed';

  @Property({ type: 'string', length: 12 })
  status!: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

  @Property({ type: 'integer' })
  total: number = 0;

  @Property({ type: 'integer' })
  passed: number = 0;

  @Property({ type: 'integer' })
  failed: number = 0;

  @Property({ type: 'integer' })
  errored: number = 0;

  @Property({ type: 'uuid' })
  createdByAdminUserId!: string;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', nullable: true })
  finishedAt: Date | null = null;

  /** Created + 14 days. */
  @Property({ type: 'datetime' })
  expiresAt!: Date;
}
