import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';
import type { QueryPair } from '@endora-commerce/contracts';

/**
 * One redirect rule (`specs/213-url-redirects/data-model.md` §1).
 *
 * Platform-global (research R-14): a storefront address belongs to a sales channel, and the
 * storefront matches before any session or organisation is known. `salesChannelId` null = every
 * channel. The constraints — the natural key unique through `naturalKeyHash`, the `check` that
 * recomputes it, and the target-kind checks — are raw SQL in the init migration.
 *
 * `sourcePath` is the normalised source **with its case kept** (the natural key; owner ruling
 * OD-2), `sourcePathFolded` the same source case-folded — what a case-insensitive channel matches
 * and where it refuses case variants; `sourceDisplay` keeps the source as typed.
 *
 * `hitCount` and `lastHitAt` are telemetry written by a raw statement that leaves `version` and
 * `updatedAt` alone (research R-15); nothing writes them through this entity.
 */
@GlobalEntity()
@Entity({ tableName: 'url_redirect_rules' })
export class UrlRedirectRule {
  [OptionalProps]?:
    | 'id'
    | 'salesChannelId'
    | 'languageCode'
    | 'sourceQuery'
    | 'sourceQueryKey'
    | 'queryHandling'
    | 'applies'
    | 'targetPath'
    | 'targetUrl'
    | 'targetEntityType'
    | 'targetEntityId'
    | 'keepRemainder'
    | 'enabled'
    | 'importId'
    | 'note'
    | 'hitCount'
    | 'lastHitAt'
    | 'version'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** `null` = all channels. */
  @Property({ type: 'uuid', nullable: true })
  salesChannelId: string | null = null;

  /** `null` = the address as the browser sends it; set = the logical path in that language. */
  @Property({ type: 'string', length: 16, nullable: true })
  languageCode: string | null = null;

  @Property({ type: 'string', length: 8 })
  matchType!: 'exact' | 'prefix' | 'pattern';

  @Property({ type: 'string', length: 2048 })
  sourcePath!: string;

  @Property({ type: 'string', length: 2048 })
  sourcePathFolded!: string;

  /** `match` query handling only: sorted, normalised `[key, value]` pairs. */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true })
  sourceQuery: QueryPair[] | null = null;

  @Property({ type: 'string', length: 512 })
  sourceQueryKey: string = '';

  @Property({ type: 'string', length: 2048 })
  sourceDisplay!: string;

  @Property({ type: 'string', length: 8 })
  queryHandling: 'ignore' | 'pass' | 'match' = 'ignore';

  @Property({ type: 'string', length: 16 })
  applies: 'always' | 'if_not_found' = 'always';

  @Property({ type: 'smallint' })
  statusCode!: 301 | 302 | 307 | 308 | 410;

  @Property({ type: 'string', length: 8 })
  targetKind!: 'path' | 'url' | 'entity' | 'none';

  @Property({ type: 'string', length: 2048, nullable: true })
  targetPath: string | null = null;

  @Property({ type: 'string', length: 2048, nullable: true })
  targetUrl: string | null = null;

  @Property({ type: 'string', length: 32, nullable: true })
  targetEntityType: string | null = null;

  @Property({ type: 'uuid', nullable: true })
  targetEntityId: string | null = null;

  @Property({ type: 'boolean' })
  keepRemainder: boolean = false;

  @Property({ type: 'boolean' })
  enabled: boolean = true;

  @Property({ type: 'string', length: 16 })
  origin!: 'manual' | 'import' | 'automatic' | 'not_found_log';

  @Property({ type: 'uuid', nullable: true })
  importId: string | null = null;

  @Property({ type: 'string', length: 500, nullable: true })
  note: string | null = null;

  /** Telemetry (research R-15); read only. */
  @Property({ type: 'bigint', columnType: 'bigint' })
  hitCount: string = '0';

  @Property({ type: 'datetime', nullable: true })
  lastHitAt: Date | null = null;

  @Property({ type: 'string', length: 64, columnType: 'char(64)' })
  naturalKeyHash!: string;

  /** Optimistic concurrency; not bumped by the hit counters. */
  @Property({ type: 'integer' })
  version: number = 1;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();

  @Property({ type: 'datetime' })
  updatedAt: Date = new Date();
}
