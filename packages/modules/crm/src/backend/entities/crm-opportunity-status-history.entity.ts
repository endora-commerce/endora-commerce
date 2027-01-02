import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/** `quote_trigger` — a quote's progress in quote-led mode (`specs/209-quote-led-crm/` FR-042). */
export type CrmStatusChangeCause = 'manual' | 'order_status' | 'system' | 'created' | 'quote_trigger';

/**
 * One status change of an Opportunity, append-only. A row is written at
 * creation too (`fromStatusCode = null`, `cause = 'created'`), so the time
 * spent in the start status is measurable.
 *
 * This is the analytics source — per-status intervals as rows. The change
 * history an operator reads is the audit log, not this table.
 */
@TransitivelyScoped('CrmOpportunity', 'opportunityId')
@Entity({ tableName: 'crm_opportunity_status_history' })
@Index({ properties: ['opportunityId', 'changedAt'] })
export class CrmOpportunityStatusHistory {
  [OptionalProps]?:
    | 'id'
    | 'fromStatusCode'
    | 'changedAt'
    | 'actorAdminUserId'
    | 'causeOrderId'
    | 'causeQuoteRequestId'
    | 'causeTrigger'
    | 'reason'
    | 'reasonAuthorAccountId'
    | 'reasonAuthorChecked';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  opportunityId!: string;

  @Property({ type: 'string', length: 64, nullable: true })
  fromStatusCode?: string | null;

  @Property({ type: 'string', length: 64 })
  @Index()
  toStatusCode!: string;

  @Property({ type: 'datetime' })
  @Index()
  changedAt: Date = new Date();

  @Property({ type: 'uuid', nullable: true })
  actorAdminUserId?: string | null;

  @Property({ type: 'string', length: 16 })
  cause!: CrmStatusChangeCause;

  /** Set when `cause = 'order_status'`. */
  @Property({ type: 'uuid', nullable: true })
  causeOrderId?: string | null;

  /** The quote whose progress moved the Opportunity, when `cause = 'quote_trigger'` — by value. */
  @Property({ type: 'uuid', nullable: true })
  causeQuoteRequestId?: string | null;

  /**
   * The trigger code, set exactly when `cause = 'quote_trigger'` (a check constraint) — the hook
   * for a later reason dictionary (FR-044).
   */
  @Property({ type: 'string', length: 64, nullable: true })
  causeTrigger?: string | null;

  @Property({ type: 'text', nullable: true })
  reason?: string | null;

  /**
   * The customer whose words `reason` is, by value, until they are erased (issue #3915). Who gave it
   * is on the quote; the erasure asks once and keeps the answer: `reasonAuthorChecked`.
   */
  @Property({ type: 'uuid', nullable: true })
  reasonAuthorAccountId?: string | null;

  @Property({ type: 'boolean', default: false })
  reasonAuthorChecked: boolean = false;
}
