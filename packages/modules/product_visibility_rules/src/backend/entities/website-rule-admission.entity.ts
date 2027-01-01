import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * A product admitted to a governed channel by its rule (data-model §3, FR-093, Q1 A). The
 * first channel status write after admission sets `postAdmissionStatusSeen`; it is exempt
 * from the reactivation hook only while the channel status it starts from is still
 * `admittedChannelStatus` (R-11).
 */
@GlobalEntity()
@Entity({ tableName: 'website_rule_admissions' })
export class WebsiteRuleAdmission {
  [OptionalProps]?: 'postAdmissionStatusSeen' | 'admittedChannelStatus';

  @PrimaryKey({ type: 'uuid' })
  salesChannelId!: string;

  @PrimaryKey({ type: 'uuid' })
  productId!: string;

  @Property({ type: 'datetime', columnType: 'timestamptz' })
  admittedAt!: Date;

  @Property({ type: 'boolean', default: false })
  postAdmissionStatusSeen: boolean = false;

  /**
   * The product's effective channel status on the channel at admission (stored channel cell,
   * else the global status); `null` = unknown (a row from before R-11), never exempt.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  admittedChannelStatus?: 'active' | 'inactive' | null;
}
