import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * NewsletterAutomationRun — feature 048. One subscriber's journey through an
 * automation. A partial unique (automation_id, subscriber_id) where status =
 * 'active' allows one open run per subscriber and automation (issue #1897,
 * created in the migration); the `once` re-entry policy is enforced in
 * `NewsletterAutomationService.enrol()`.
 */
@GlobalEntity()
@Entity({ tableName: 'newsletter_automation_runs' })
@Index({ properties: ['automationId'] })
@Index({ name: 'nar_subscriber_automation_idx', properties: ['subscriberId', 'automationId'] })
export class NewsletterAutomationRun {
  [OptionalProps]?:
    | 'currentStep'
    | 'status'
    | 'nextStepAt'
    | 'nextStepJobId'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid', fieldName: 'automation_id' })
  automationId!: string;

  @Property({ type: 'uuid', fieldName: 'subscriber_id' })
  subscriberId!: string;

  /**
   * The step the run waits for, as its place in the automation's list. An edit
   * of the list moves it (`positionAfterEdit`); at the end of the list there is
   * no step to wait for, and the run completes once the automation is active.
   */
  @Property({ type: 'integer', fieldName: 'current_step' })
  currentStep: number = 0;

  /** `cancelled`: the subscriber left the newsletter, or consented only in other sales channels. `expired`: a step was more than seven days late (issue #3185). */
  @Property({ type: 'string', length: 16 })
  status: 'active' | 'completed' | 'cancelled' | 'expired' = 'active';

  @Property({ type: 'datetime', fieldName: 'next_step_at', nullable: true })
  nextStepAt: Date | null = null;

  @Property({ type: 'string', length: 128, fieldName: 'next_step_job_id', nullable: true })
  nextStepJobId: string | null = null;

  @Property({ type: 'datetime', fieldName: 'created_at', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', fieldName: 'updated_at', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
