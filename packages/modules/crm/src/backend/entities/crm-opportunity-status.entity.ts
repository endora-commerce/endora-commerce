import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import type { OpportunityStageKind } from '@endora-commerce/contracts';
import { randomUUID } from 'crypto';

/** The stage kind (`specs/209-quote-led-crm/` FR-053): `closed` is neither won nor lost. */
export type CrmOpportunityStatusKind = OpportunityStageKind;

/**
 * A named state in the configurable Opportunity workflow. `code` is the stable
 * identifier `crm_opportunities.status_code` holds by value; it is immutable
 * after create. `kind` says what the status means for the Opportunity — still
 * worked, or closed as won, lost or neither (`closed`). At most one row is initial (a partial unique
 * index); the service requires exactly one, and that it is `open`.
 *
 * Platform-wide configuration, as `OrderStatus` is.
 */
@GlobalEntity()
@Entity({ tableName: 'crm_opportunity_statuses' })
export class CrmOpportunityStatus {
  [OptionalProps]?:
    | 'id'
    | 'name'
    | 'isInitial'
    | 'weight'
    | 'color'
    | 'stallThresholdDays'
    | 'stallThresholdSetAt'
    | 'winProbability'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 64 })
  @Unique()
  code!: string;

  /** Localized labels, e.g. `{ en: 'New', pl: 'Nowa' }`. */
  @Property({ type: 'json' })
  name: Record<string, string> = {};

  /** Fallback when the viewer's language is missing from `name`. */
  @Property({ type: 'string', length: 120 })
  defaultName!: string;

  @Property({ type: 'string', length: 8 })
  kind!: CrmOpportunityStatusKind;

  @Property({ type: 'boolean' })
  isInitial: boolean = false;

  /** Display order, and the board's column order. */
  @Property({ type: 'integer' })
  weight: number = 100;

  /** Badge colour as a `#rrggbb` hex value. */
  @Property({ type: 'string', length: 16 })
  color: string = '#64748b';

  /**
   * `specs/224-crm-stalled-opportunities/` FR-010 — how many 24-hour periods an Opportunity may
   * stay in this status before it is stalled; `null`, never. Only an open status carries one
   * (a check constraint).
   */
  @Property({ type: 'integer', nullable: true })
  stallThresholdDays?: number | null;

  /**
   * FR-012 — when `stallThresholdDays` took its current value; `null` exactly when it is
   * `null` (a check constraint). A stay that crossed before it is recorded silently.
   */
  @Property({ type: 'datetime', nullable: true })
  stallThresholdSetAt?: Date | null;

  /** FR-014 — the win probability of an open status, in per cent; `null`, none. No default. */
  @Property({ type: 'smallint', nullable: true })
  winProbability?: number | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
