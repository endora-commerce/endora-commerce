import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';
import type { CampaignFailureReason, CampaignStatus } from '@endora-commerce/contracts';

/** NewsletterCampaign — feature 048. A one-off bulk send to a target audience. */
@GlobalEntity()
@Entity({ tableName: 'newsletter_campaigns' })
export class NewsletterCampaign {
  [OptionalProps]?:
    | 'salesChannelId'
    | 'targetTagIds'
    | 'audienceByChannel'
    | 'audienceByLanguage'
    | 'trackingEnabled'
    | 'status'
    | 'scheduledAt'
    | 'dispatchJobId'
    | 'failureReason'
    | 'stats'
    | 'version'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 200 })
  name!: string;

  @Property({ type: 'text' })
  subject!: string;

  @Property({ type: 'json' })
  content: Record<string, unknown> = {};

  @Property({ type: 'uuid', fieldName: 'sales_channel_id', nullable: true })
  salesChannelId: string | null = null;

  @Property({ type: 'string', length: 12 })
  language!: string;

  @Property({ type: 'string', length: 16, fieldName: 'target_type' })
  targetType: 'all' | 'group' | 'tag' | 'tag_list' = 'all';

  @Property({ type: 'json', fieldName: 'target_tag_ids' })
  targetTagIds: string[] = [];

  /** Only subscribers with an active marketing consent given in `salesChannelId` (issue #3176). */
  @Property({ type: 'boolean', fieldName: 'audience_by_channel' })
  audienceByChannel: boolean = false;

  /** Only subscribers whose own language is `language` (issue #3176). */
  @Property({ type: 'boolean', fieldName: 'audience_by_language' })
  audienceByLanguage: boolean = false;

  @Property({ type: 'boolean', fieldName: 'tracking_enabled' })
  trackingEnabled: boolean = true;

  @Property({ type: 'string', length: 16 })
  status: CampaignStatus = 'draft';

  @Property({ type: 'datetime', fieldName: 'scheduled_at', nullable: true })
  scheduledAt: Date | null = null;

  @Property({ type: 'string', length: 128, fieldName: 'dispatch_job_id', nullable: true })
  dispatchJobId: string | null = null;

  /** Why the campaign was not sent, or not to everybody, apart from failures of single e-mails. */
  @Property({ type: 'string', length: 32, fieldName: 'failure_reason', nullable: true })
  failureReason: CampaignFailureReason | null = null;

  @Property({ type: 'json' })
  stats: Record<string, unknown> = {};

  @Property({ type: 'integer' })
  version: number = 1;

  @Property({ type: 'datetime', fieldName: 'created_at', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', fieldName: 'updated_at', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
