import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'node:crypto';

/**
 * One address the storefront answered 404 for (`specs/213-url-redirects/data-model.md` §4): the
 * normalised path without its query, hit counts and the dismiss/resolve markers. No column holds
 * personal data.
 */
@GlobalEntity()
@Entity({ tableName: 'url_redirect_not_found_paths' })
@Unique({ properties: ['salesChannelId', 'path'] })
export class UrlRedirectNotFoundPath {
  [OptionalProps]?: 'id' | 'truncated' | 'hits' | 'dismissedAt' | 'resolvedRuleId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  salesChannelId!: string;

  @Property({ type: 'string', length: 512 })
  path!: string;

  @Property({ type: 'boolean' })
  truncated: boolean = false;

  @Property({ type: 'bigint', columnType: 'bigint' })
  hits: string = '1';

  @Property({ type: 'datetime' })
  firstSeenAt!: Date;

  @Property({ type: 'datetime' })
  lastSeenAt!: Date;

  @Property({ type: 'datetime', nullable: true })
  dismissedAt: Date | null = null;

  /** Set when a rule is created from this entry; set null when that rule is deleted. */
  @Property({ type: 'uuid', nullable: true })
  resolvedRuleId: string | null = null;
}
