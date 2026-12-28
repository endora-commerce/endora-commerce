import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/** The hashes of a channel that has a state row and has never compiled. */
export const NEVER_COMPILED_HASH = '0'.repeat(64);

/**
 * One sales channel's last compile (`specs/213-url-redirects/data-model.md` §2): the public map's
 * revision and hash, the lazy set's hash, counts and warnings. A derived artefact, rebuilt from the
 * rules and the address sources; the Redis map is the serving copy.
 */
@GlobalEntity()
@Entity({ tableName: 'url_redirect_channel_states' })
export class UrlRedirectChannelState {
  [OptionalProps]?: 'revision' | 'ruleCount' | 'exactCount' | 'patternCount' | 'prefixCount' | 'byteSize' | 'warnings';

  @PrimaryKey({ type: 'uuid' })
  salesChannelId!: string;

  /** Increases only when `publicHash` changes. */
  @Property({ type: 'bigint', columnType: 'bigint' })
  revision: string = '0';

  @Property({ type: 'string', length: 64, columnType: 'char(64)' })
  publicHash!: string;

  @Property({ type: 'string', length: 64, columnType: 'char(64)' })
  lazyHash!: string;

  @Property({ type: 'datetime' })
  compiledAt!: Date;

  /** Since when the compile fails for good (T150); `null` once one succeeds. */
  @Property({ type: 'datetime', nullable: true })
  failedSince?: Date | null;

  @Property({ type: 'integer' })
  ruleCount: number = 0;

  @Property({ type: 'integer' })
  exactCount: number = 0;

  @Property({ type: 'integer' })
  patternCount: number = 0;

  @Property({ type: 'integer' })
  prefixCount: number = 0;

  @Property({ type: 'integer' })
  byteSize: number = 0;

  /** `[{ ruleId, code }]`, at most 1 000, then a truncated count. */
  @Property({ type: 'json', columnType: 'jsonb' })
  warnings: unknown[] = [];
}
