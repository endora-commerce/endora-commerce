import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { OrgScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

export type CrmQuoteOpportunityState = 'pending' | 'created' | 'failed' | 'skipped' | 'abandoned' | 'detached';
export type CrmQuoteOpportunitySkipReason =
  | 'no_currency'
  | 'already_linked'
  | 'field_rule'
  | 'mode_off'
  | 'attempts_exhausted';

/**
 * The pairing of a quote with its Opportunity in quote-led mode
 * (`specs/209-quote-led-crm/` data-model.md §2, research R-03): one row per quote created in
 * the mode, written before the Opportunity exists. It is the marker of a quote's Opportunity
 * (FR-048), the retry queue of a failed create (FR-014), the "first response already fired"
 * memory (`sharedTriggerAt`) and the answer the projects module asks (FR-032a).
 *
 * `@OrgScoped` on the quote's buyer (Constitution XI), which equals the Opportunity's
 * Organization while `created` and follows a branch change; moved by an Organization merge.
 * `quoteRequestId` is held by value — `quote_requests` owns the quote.
 *
 * `lastError` is capped, never returned by a route and nulled on `created` and 90 days after a
 * terminal state (the sweep's `purgeExpiredPairingErrorsCommand`); the log keeps the full error.
 */
@OrgScoped()
@Entity({ tableName: 'crm_quote_opportunities' })
export class CrmQuoteOpportunity {
  [OptionalProps]?:
    | 'id'
    | 'opportunityId'
    | 'skipReason'
    | 'attempts'
    | 'lastErrorCode'
    | 'lastError'
    | 'firstFailedAt'
    | 'nextAttemptAt'
    | 'sharedTriggerAt'
    | 'reconciledAt'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Unique({ name: 'crm_quote_opportunities_quote_request_unique' })
  quoteRequestId!: string;

  /** The quote's number, immutable — shown on board cards without a port call. */
  @Property({ type: 'string', length: 64 })
  quoteBusinessId!: string;

  @Property({ type: 'uuid' })
  @Index()
  organizationId!: string;

  /** Set while `created`; emptied (`on delete set null`) after a mode-off delete set `detached`. */
  @Property({ type: 'uuid', nullable: true })
  @Unique({ name: 'crm_quote_opportunities_opportunity_unique' })
  opportunityId?: string | null;

  @Property({ type: 'string', length: 16 })
  state!: CrmQuoteOpportunityState;

  /** Set exactly when `skipped` or `abandoned` (`abandoned` carries `mode_off` or `attempts_exhausted`). */
  @Property({ type: 'string', length: 32, nullable: true })
  skipReason?: CrmQuoteOpportunitySkipReason | null;

  @Property({ type: 'integer' })
  attempts: number = 0;

  @Property({ type: 'string', length: 64, nullable: true })
  lastErrorCode?: string | null;

  @Property({ type: 'string', length: 4000, nullable: true })
  lastError?: string | null;

  /** The 24-hour stop counts from here (research R-03). */
  @Property({ type: 'datetime', nullable: true })
  firstFailedAt?: Date | null;

  /** Set while `pending` or `failed` (a check constraint). */
  @Property({ type: 'datetime', nullable: true })
  nextAttemptAt?: Date | null;

  /** Set once, when the `shared` trigger fired (Q9). */
  @Property({ type: 'datetime', nullable: true })
  sharedTriggerAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  reconciledAt?: Date | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
