import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/** The hosts storefronts reported on a channel's sitemap requests. Written while serving, never by a build. */
@GlobalEntity()
@Entity({ tableName: 'sitemap_channel_host_check' })
export class SitemapChannelHostCheck {
  @PrimaryKey({ type: 'uuid' })
  salesChannelId!: string;

  /** The last host that differed from the configured one, or `invalid` for a value that is no host. */
  @Property({ type: 'string', length: 253, nullable: true })
  mismatchHost?: string | null;

  @Property({ type: 'datetime', nullable: true })
  mismatchAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  matchAt?: Date | null;
}
