import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';

/**
 * InvoiceDeferredIssue — issue #2903. The automatic VAT invoice of an order
 * that waits: the order reached the status it is invoiced at while a return of
 * it had a settlement started and not finished. One row per order, deleted
 * with the issue of the order's invoice, whoever issues it.
 *
 * It follows its order for tenancy, as an invoice does. The return's id and
 * reference are for display alone; what is waited for is asked again each time.
 */
@TransitivelyScoped('Order', 'orderId')
@Entity({ tableName: 'invoice_deferred_issues' })
export class InvoiceDeferredIssue {
  [OptionalProps]?: 'returnCaseId' | 'returnReference' | 'refusalCode' | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  orderId!: string;

  @Property({ type: 'uuid', nullable: true })
  returnCaseId?: string | null = null;

  @Property({ type: 'string', length: 64, nullable: true })
  returnReference?: string | null = null;

  /** Why the last attempt was refused once no return was in the way; `null` while one is. */
  @Property({ type: 'string', length: 64, nullable: true })
  refusalCode?: string | null = null;

  /** When the invoice was first due: the day of its sale, whenever it is issued. */
  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
