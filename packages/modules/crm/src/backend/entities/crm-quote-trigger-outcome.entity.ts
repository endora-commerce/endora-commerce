import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

export type CrmQuoteTriggerOutcomeKind = 'applied' | 'unmapped' | 'ignored_closed' | 'skipped';

/**
 * What one quote trigger did to a quote's Opportunity (`specs/203-quote-led-crm/`
 * data-model.md §2, research R-06): moved it (`applied`), found no stage mapped (`unmapped`),
 * found it closed (`ignored_closed`) or was refused (`skipped`, `detail` the refusal code).
 *
 * Its history: scoped through the Opportunity and gone with it (`on delete cascade`). At most
 * one settled row per trigger per Opportunity — a partial unique index on
 * `(opportunity_id, trigger_code) where outcome <> 'skipped'` is the catch-up's "already
 * handled" — so it grows with quotes, not with time.
 */
@TransitivelyScoped('CrmOpportunity', 'opportunityId')
@Entity({ tableName: 'crm_quote_trigger_outcomes' })
@Index({ properties: ['opportunityId', 'occurredAt'] })
export class CrmQuoteTriggerOutcome {
  [OptionalProps]?: 'id' | 'targetStatusCode' | 'detail' | 'occurredAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  opportunityId!: string;

  /** By value — `quote_requests` owns the quote. */
  @Property({ type: 'uuid' })
  quoteRequestId!: string;

  @Property({ type: 'string', length: 64 })
  triggerCode!: string;

  /** The stage the trigger is mapped to; `null` when unmapped. */
  @Property({ type: 'string', length: 64, nullable: true })
  targetStatusCode?: string | null;

  @Property({ type: 'string', length: 16 })
  outcome!: CrmQuoteTriggerOutcomeKind;

  /** The refusal code, set exactly when `skipped` (a check constraint). */
  @Property({ type: 'string', length: 64, nullable: true })
  detail?: string | null;

  @Property({ type: 'datetime' })
  occurredAt: Date = new Date();
}
