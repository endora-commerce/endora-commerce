import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/** One URL key of a left-off product that is another product's on the channel. */
export interface LeftOffConflict {
  readonly key: string;
  /** The language the product has the key in; `null` — for the whole channel. */
  readonly languageCode: string | null;
  /** A former address of the other product. */
  readonly former: boolean;
  readonly heldByProductId: string | null;
  /** The language the other product has the key in; `null` — for the whole channel. */
  readonly heldByLanguageCode: string | null;
}

/**
 * A product that meets the rule of a channel and could not be added to it (issue #3495): what the
 * last evaluation of the product found. Names are read when the list is shown, for who reads it.
 */
@GlobalEntity()
@Entity({ tableName: 'website_rule_left_offs' })
export class WebsiteRuleLeftOff {
  @PrimaryKey({ type: 'uuid' })
  salesChannelId!: string;

  @PrimaryKey({ type: 'uuid' })
  productId!: string;

  /** Empty when something other than a URL key keeps the product off. */
  @Property({ type: 'json', columnType: 'jsonb' })
  conflicts!: LeftOffConflict[];
}
