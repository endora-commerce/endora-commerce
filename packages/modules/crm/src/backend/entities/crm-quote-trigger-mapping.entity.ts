import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One quote trigger mapped to the stage it moves a quote's Opportunity to
 * (`specs/209-quote-led-crm/` data-model.md §2, FR-040). A trigger mapped to nothing has no
 * row. Platform-wide configuration, as the order-status mapping is; kept while the mode is off.
 *
 * `opportunityStatusCode` is a foreign key to `crm_opportunity_statuses(code)`
 * `on delete restrict` — stricter than the order-status mapping on purpose (analyze A-2): the
 * service refuses deleting a mapped stage first, and the key is the backstop.
 */
@GlobalEntity()
@Entity({ tableName: 'crm_quote_trigger_mappings' })
export class CrmQuoteTriggerMapping {
  [OptionalProps]?: 'id' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** A built-in or registered trigger code (`quoteTriggerCodeSchema`, a check constraint). */
  @Property({ type: 'string', length: 64 })
  @Unique({ name: 'crm_quote_trigger_mappings_trigger_code_unique' })
  triggerCode!: string;

  @Property({ type: 'string', length: 64 })
  @Index()
  opportunityStatusCode!: string;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
