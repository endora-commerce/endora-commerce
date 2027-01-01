import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * The fencing epoch of the website-rule membership pass (FR-108, data-model §3): one row, `id = 1`.
 * Written only by a pass that has taken the pass lock, read `for share` first in every membership
 * batch. Never deleted: a missing row fails every pass closed.
 */
@GlobalEntity()
@Entity({ tableName: 'website_rule_pass_epochs' })
export class WebsiteRulePassEpoch {
  /** Always 1 (`check ("id" = 1)` in the migration); never generated. */
  @PrimaryKey({ type: 'smallint', autoincrement: false })
  id!: number;

  /** A `bigint`, read as text. */
  @Property({ type: 'bigint', columnType: 'bigint' })
  epoch!: string;
}
