import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';

/**
 * An anonymised account whose own texts were removed from the quote requests (issue #3914), and by
 * which version of the rules (`CUSTOMER_TEXT_ERASURE_RULES_VERSION`). The daily pass skips an
 * account whose version is current, so each account is done once, and raising the version takes
 * every earlier account up again.
 *
 * `customerAccountId` is the account's own key: one row per account.
 */
@TransitivelyScoped('CustomerAccount', 'customerAccountId')
@Entity({ tableName: 'quote_request_customer_erasures' })
export class QuoteRequestCustomerErasure {
  [OptionalProps]?: 'erasedAt';

  @PrimaryKey({ type: 'uuid' })
  customerAccountId!: string;

  @Property({ type: 'integer' })
  rulesVersion!: number;

  @Property({ type: 'datetime' })
  erasedAt: Date = new Date();
}
