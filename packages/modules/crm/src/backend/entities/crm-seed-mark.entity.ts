import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * A one-off seed CRM has applied, by key (`specs/209-quote-led-crm/` data-model.md §2,
 * research R-05): `quote_led_defaults` — the stages, trigger mappings and transitions the first
 * switch-on of quote-led mode added. `summary` records what was seeded, what was recognised and
 * what was not touched. Platform-wide.
 */
@GlobalEntity()
@Entity({ tableName: 'crm_seed_marks' })
export class CrmSeedMark {
  [OptionalProps]?: 'appliedAt';

  @PrimaryKey({ type: 'string', length: 64 })
  key!: string;

  @Property({ type: 'datetime' })
  appliedAt: Date = new Date();

  @Property({ type: 'json' })
  summary!: Record<string, unknown>;
}
