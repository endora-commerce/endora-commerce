import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { randomUUID } from 'crypto';
import type { InvoiceBuyer, SellerCompanyData } from '@endora-commerce/contracts';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import type { StoredInvoiceLabels } from '../document/issued-labels.js';

/**
 * DebitNote — issue #2787 (PR 3). The debit note ("nota księgowa (obciążeniowa)")
 * documenting damages, or a contractual penalty, withheld on a return. Outside VAT: not an `Invoice` kind, never in an invoice list, a
 * ledger or e-invoicing, numbered in a series of its own (`debit_note`).
 *
 * Frozen at issue — everything its PDF is drawn from is stored with it. One
 * per return case (`returnCaseId`, the idempotency key). It follows its order
 * for tenancy, as an invoice does; it has no Organization column of its own.
 */
@TransitivelyScoped('Order', 'orderId')
@Entity({ tableName: 'debit_notes' })
export class DebitNote {
  [OptionalProps]?:
    | 'id'
    | 'createdAt'
    | 'updatedAt'
    | 'orderNumber'
    | 'returnReference'
    | 'salesChannelId'
    | 'invoiceId'
    | 'invoiceNumber'
    | 'correctionId'
    | 'correctionNumber'
    | 'primaryLanguage'
    | 'secondaryLanguage'
    | 'issuedLabels';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 64 })
  @Unique()
  number!: string;

  @Property({ type: 'uuid' })
  @Index()
  orderId!: string;

  /** The order's business id at issue. */
  @Property({ type: 'string', length: 64, nullable: true })
  orderNumber?: string | null = null;

  /** The return case the damages were withheld on; one note per case. */
  @Property({ type: 'uuid' })
  @Unique()
  returnCaseId!: string;

  /** The case's RMA number at issue. */
  @Property({ type: 'string', length: 64, nullable: true })
  returnReference?: string | null = null;

  @Property({ type: 'uuid', nullable: true })
  salesChannelId?: string | null = null;

  @Property({ type: 'datetime' })
  issuedAt!: Date;

  /**
   * Issue #3424 — the day the document is dated: `issuedAt` in the sales channel's time zone when it
   * was issued. `null` on a document issued before the column and on an imported one, whose day is
   * the UTC one it has printed. Read it through `documentDayOf`.
   */
  @Property({ type: 'date', nullable: true })
  issuedOn?: string | null = null;

  /** The day the case was settled: the day of the set-off against the refund. */
  @Property({ type: 'date' })
  settledOn!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  /** Gross: there is no VAT on a debit note. */
  @Property({ type: 'decimal', precision: 14, scale: 2 })
  total!: string;

  @Property({ type: 'json' })
  sellerSnapshot!: SellerCompanyData;

  @Property({ type: 'json' })
  buyerSnapshot!: InvoiceBuyer;

  /** The order's VAT invoice when the note was issued. */
  @Property({ type: 'uuid', nullable: true })
  invoiceId?: string | null = null;

  @Property({ type: 'string', length: 64, nullable: true })
  invoiceNumber?: string | null = null;

  /** The case's corrective invoice when the note was issued. */
  @Property({ type: 'uuid', nullable: true })
  correctionId?: string | null = null;

  @Property({ type: 'string', length: 64, nullable: true })
  correctionNumber?: string | null = null;

  /** Issue #3389 — the languages the note was issued in; none on a note issued before. */
  @Property({ type: 'string', length: 16, nullable: true })
  primaryLanguage?: string | null = null;

  @Property({ type: 'string', length: 16, nullable: true })
  secondaryLanguage?: string | null = null;

  /** Issue #3389 — the labels the note was issued with, so a later change of a translation does not change it. */
  @Property({ type: 'json', nullable: true })
  issuedLabels?: StoredInvoiceLabels | null = null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
