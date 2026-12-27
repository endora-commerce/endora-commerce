import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/** How a stall fact came to be recorded (`domain/opportunity-stall.ts`, `stallOrigin`). */
export type CrmOpportunityStallOrigin = 'crossed' | 'baseline' | 'late';

/** What became of the alert of a stall fact (`specs/224-crm-stalled-opportunities/` data-model.md §2). */
export type CrmOpportunityStallAlertState =
  | 'pending'
  | 'sending'
  | 'bell'
  | 'digest'
  | 'no_recipient'
  | 'not_present'
  | 'ended'
  | 'interrupted'
  | 'silent';

/**
 * A stall fact (`specs/224-crm-stalled-opportunities/` data-model.md §2): the recorded moment
 * the stall job first found one stay of an Opportunity in one status longer than that
 * status's idle threshold, with what the Opportunity was then — its assignee, effective value,
 * currency and the status's win probability. Nothing about it is rewritten by a later change
 * of threshold or value; only the alert columns move, and only the job moves them.
 *
 * **One per stay.** `status_history_id` — the history row that began the stay — is unique, so
 * a second fact for one stay is refused by the database whatever the timing or the number of
 * workers; a stay that begins again has a new history row, hence a new fact.
 *
 * Scoped through its Opportunity and gone with it (`on delete cascade`), as the status history
 * is. It is read only joined to its Opportunity, or under the job's named system scope.
 */
@TransitivelyScoped('CrmOpportunity', 'opportunityId')
@Entity({ tableName: 'crm_opportunity_stalls' })
export class CrmOpportunityStall {
  [OptionalProps]?: 'id' | 'assignedAdminUserId' | 'value' | 'winProbability' | 'alertAdminUserId' | 'alertHandledAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  opportunityId!: string;

  /** The history row that began the stay — the stay's identity. */
  @Property({ type: 'uuid' })
  @Unique({ name: 'crm_opportunity_stalls_stay_unique' })
  statusHistoryId!: string;

  /** By value, as everywhere in the module: a deleted status leaves its code. */
  @Property({ type: 'string', length: 64 })
  statusCode!: string;

  @Property({ type: 'datetime' })
  enteredAt!: Date;

  /** The threshold in force when the fact was recorded, in 24-hour periods. */
  @Property({ type: 'integer' })
  thresholdDays!: number;

  @Property({ type: 'datetime' })
  crossedAt!: Date;

  @Property({ type: 'datetime' })
  @Index()
  recordedAt!: Date;

  @Property({ type: 'string', length: 8 })
  origin!: CrmOpportunityStallOrigin;

  /** The assignee when recorded, by value. */
  @Property({ type: 'uuid', nullable: true })
  assignedAdminUserId?: string | null;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  /** The effective value when recorded; `null` for an Opportunity that had none. */
  @Property({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  value?: string | null;

  /** The status's win probability when recorded, in per cent. */
  @Property({ type: 'smallint', nullable: true })
  winProbability?: number | null;

  @Property({ type: 'string', length: 16 })
  alertState!: CrmOpportunityStallAlertState;

  /** Who was told — by a bell entry or a summary entry — by value. */
  @Property({ type: 'uuid', nullable: true })
  alertAdminUserId?: string | null;

  /** The claim stamp while `sending`, then the moment the alert was settled. */
  @Property({ type: 'datetime', nullable: true })
  alertHandledAt?: Date | null;
}
