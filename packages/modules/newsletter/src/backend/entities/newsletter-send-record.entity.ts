import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * NewsletterSendRecord — feature 048. Per-recipient send + the atomic
 * idempotency claim (Principle X). `id` is the stable provider messageId.
 * Unique (campaign_id, subscriber_id) / (automation_run_id, step_id,
 * subscriber_id) partial indexes are created in the migration.
 */
@GlobalEntity()
@Entity({ tableName: 'newsletter_send_records' })
@Index({ properties: ['subscriberId'] })
@Index({ properties: ['status'] })
export class NewsletterSendRecord {
  [OptionalProps]?:
    | 'campaignId'
    | 'automationRunId'
    | 'stepIndex'
    | 'stepId'
    | 'status'
    | 'providerMessageId'
    | 'error'
    | 'openedAt'
    | 'clickCount'
    | 'sentAt'
    | 'claimToken'
    | 'claimedUntil'
    | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid', fieldName: 'campaign_id', nullable: true })
  campaignId: string | null = null;

  @Property({ type: 'uuid', fieldName: 'automation_run_id', nullable: true })
  automationRunId: string | null = null;

  @Property({ type: 'integer', fieldName: 'step_index', nullable: true })
  stepIndex: number | null = null;

  /** The automation step that was sent; `stepIndex` is where it stood then. */
  @Property({ type: 'uuid', fieldName: 'step_id', nullable: true })
  stepId: string | null = null;

  @Property({ type: 'uuid', fieldName: 'subscriber_id' })
  subscriberId!: string;

  @Property({ type: 'string', length: 16 })
  status: 'queued' | 'sent' | 'failed' | 'bounced' | 'complained' | 'skipped' = 'queued';

  @Property({ type: 'string', length: 255, fieldName: 'provider_message_id', nullable: true })
  providerMessageId: string | null = null;

  @Property({ type: 'text', nullable: true })
  error: string | null = null;

  @Property({ type: 'datetime', fieldName: 'opened_at', nullable: true })
  openedAt: Date | null = null;

  @Property({ type: 'integer', fieldName: 'click_count' })
  clickCount: number = 0;

  @Property({ type: 'datetime', fieldName: 'sent_at', nullable: true })
  sentAt: Date | null = null;

  /** The run that sends this record now, and until when no other may (issue #3471). A campaign's records only. */
  @Property({ type: 'uuid', fieldName: 'claim_token', nullable: true })
  claimToken: string | null = null;

  @Property({ type: 'datetime', fieldName: 'claimed_until', nullable: true })
  claimedUntil: Date | null = null;

  @Property({ type: 'datetime', fieldName: 'created_at', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
