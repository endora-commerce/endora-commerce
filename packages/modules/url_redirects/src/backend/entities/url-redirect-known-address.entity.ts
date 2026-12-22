import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * The last storefront address `url_redirects` observed for a tracked entity
 * (`specs/213-url-redirects/data-model.md` §5a, research R-8), so a move is detected by comparison
 * and survives a lost event. A derived observation, not audited; the automatic rules it leads to
 * are Commands.
 */
@GlobalEntity()
@Entity({ tableName: 'url_redirect_known_addresses' })
export class UrlRedirectKnownAddress {
  @PrimaryKey({ type: 'string', length: 32 })
  entityType!: string;

  @PrimaryKey({ type: 'uuid' })
  entityId!: string;

  @PrimaryKey({ type: 'uuid' })
  salesChannelId!: string;

  @PrimaryKey({ type: 'string', length: 16 })
  languageCode!: string;

  /** Without the language prefix. */
  @Property({ type: 'string', length: 2048 })
  logicalPath!: string;

  /** sha256 of `logicalPath` (index-sized). */
  @Property({ type: 'string', length: 64, columnType: 'char(64)' })
  pathHash!: string;

  @Property({ type: 'datetime' })
  observedAt!: Date;
}
