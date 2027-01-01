import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';

/**
 * The note a customer typed at checkout, kept apart from its order once their account is anonymized (issue
 * #3938). It is moved here, out of `orders.customer_note`, so every reader of the order finds none, with no
 * filter to forget. The one way to read it is `KeptCustomerNoteService.read`, which records the reading.
 *
 * It keeps facts and no date of deletion: the status that ended the order and when it was reached, when the
 * note was put away, and the period in force at that moment.
 *
 * `@TransitivelyScoped`: no tenant column, so a caller loads the order through its scoped read first.
 */
@TransitivelyScoped('Order', 'orderId')
@Entity({ tableName: 'order_kept_customer_notes' })
export class OrderKeptCustomerNote {
  @PrimaryKey({ type: 'uuid' })
  orderId!: string;

  @Property({ type: 'text' })
  note!: string;

  @Property({ type: 'string', length: 64 })
  orderStatus!: string;

  @Property({ type: 'datetime' })
  orderEndedAt!: Date;

  @Property({ type: 'datetime' })
  putAwayAt!: Date;

  /** `customer_accounts.kept_data_retention_years` when the note was put away. */
  @Property({ type: 'smallint' })
  retentionYears!: number;
}
