import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

export type SitemapBuildStatus = 'idle' | 'queued' | 'building' | 'failed';

/**
 * The state of one sales channel's sitemap (`specs/217-sitemap-index/data-model.md`). The two
 * `…RequestedAt` columns are the durable requests; every write of a builder is conditional on
 * `buildToken` (`services/sitemap-fence.ts`).
 */
@GlobalEntity()
@Entity({ tableName: 'sitemap_channel_state' })
export class SitemapChannelState {
  [OptionalProps]?: 'generationSeq' | 'status' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  salesChannelId!: string;

  /** The generation readers get; `null` = never built. */
  @Property({ type: 'integer', nullable: true })
  servedGeneration?: number | null;

  /** The previous one, still answerable until {@link retiredUntil}: a cached index names its files. */
  @Property({ type: 'integer', nullable: true })
  retiredGeneration?: number | null;

  @Property({ type: 'datetime', nullable: true })
  retiredUntil?: Date | null;

  @Property({ type: 'integer', nullable: true })
  buildingGeneration?: number | null;

  /** The last number allocated; never reused, so a killed build's rows collide with nothing. */
  @Property({ type: 'integer', default: 0 })
  generationSeq: number = 0;

  @Property({ type: 'uuid', nullable: true })
  buildToken?: string | null;

  /** When the token was taken: a request made up to then is done by that pass, a later one is not. */
  @Property({ type: 'datetime', nullable: true })
  passStartedAt?: Date | null;

  @Property({ type: 'string', length: 16, default: 'idle' })
  status: SitemapBuildStatus = 'idle';

  @Property({ type: 'datetime', nullable: true })
  generationRequestedAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  refreshRequestedAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  lastReconciledAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  lastBuiltAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  lastFailedAt?: Date | null;

  @Property({ type: 'text', nullable: true })
  lastError?: string | null;

  @Property({ type: 'string', length: 24, nullable: true })
  lastFailureCode?: string | null;

  @Property({ type: 'string', length: 24, nullable: true })
  lastFailureType?: string | null;

  @Property({ type: 'string', length: 64, nullable: true })
  lastFailureModule?: string | null;

  @Property({ type: 'text', nullable: true })
  origin?: string | null;

  @Property({ type: 'string', length: 16, nullable: true })
  originSource?: string | null;

  /** SHA-256 of the origin, languages and prefixes the served generation was built with. */
  @Property({ type: 'character', length: 64, nullable: true })
  scopeSignature?: string | null;

  @Property({ type: 'datetime', defaultRaw: 'now()' })
  updatedAt: Date = new Date();
}
