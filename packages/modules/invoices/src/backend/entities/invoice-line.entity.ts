import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * Issue #904 — what an invoice line is (`invoice_lines.line_kind`). A
 * `price_reduction` lowers the value of goods the buyer keeps: an invoice or a
 * proforma carries one for a complaint refunded before it was issued (issue
 * #1364), negative, at the goods' rate, naming the order item and stored with
 * quantity 0 — the shape a correction's reduction has (#885). A `retained`
 * line (issue #854) is an amount withheld on a return, at the VAT rate of the
 * goods it was withheld from; it names no order item, so a correction never
 * reads it as goods. The others are an issued document's.
 */
export const INVOICE_LINE_KINDS = ['goods', 'delivery', 'payment_surcharge', 'discount', 'price_reduction', 'retained'] as const;
export type InvoiceLineKind = (typeof INVOICE_LINE_KINDS)[number];

/**
 * Immutable snapshot of one invoice line at issuance (feature 047). Independent
 * of later order edits. For corrections, holds the corrected delta lines.
 */
@GlobalEntity()
@Entity({ tableName: 'invoice_lines' })
@Index({ properties: ['invoiceId', 'ordinal'] })
export class InvoiceLine {
  [OptionalProps]?: 'id' | 'orderItemId' | 'lineKind' | 'secondaryName' | 'secondaryUnit';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  invoiceId!: string;

  @Property({ type: 'integer' })
  ordinal!: number;

  @Property({ type: 'string', length: 512 })
  name!: string;

  @Property({ type: 'string', length: 32 })
  unit!: string;

  /** Issue #2556 — the name and the unit in the invoice's `secondaryLanguage`; `null` when it has none. */
  @Property({ type: 'string', length: 512, nullable: true })
  secondaryName?: string | null = null;

  @Property({ type: 'string', length: 32, nullable: true })
  secondaryUnit?: string | null = null;

  @Property({ type: 'decimal', precision: 12, scale: 3 })
  quantity!: string;

  @Property({ type: 'decimal', precision: 14, scale: 4 })
  unitNetPrice!: string;

  @Property({ type: 'decimal', precision: 5, scale: 4 })
  taxRate!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  netValue!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  grossValue!: string;

  @Property({ type: 'uuid', nullable: true })
  orderItemId?: string | null;

  /**
   * Issue #904 — the line's kind, written for every line of an invoice or a
   * proforma issued from now on, the 0 % delivery and surcharge lines included.
   * `null`: a line issued before, or one no writer names yet (a correction's
   * goods and discount lines), told apart as it always was — by its
   * `orderItemId` and its sign. A correction's credited delivery or surcharge
   * (issue #876) is written with its kind: it names no order item and is
   * positive, so nothing else would tell the two apart.
   */
  @Property({ type: 'string', length: 24, nullable: true })
  lineKind?: InvoiceLineKind | null = null;
}
