import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { randomUUID } from 'crypto';
import type {
  CorrectionCause,
  CorrectionWording,
  ExternalDocumentRef,
  InvoiceBuyer,
  SellerCompanyData,
} from '@endora-commerce/contracts';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import type { StoredInvoiceLabels } from '../document/issued-labels.js';

/** One row of a stored per-rate VAT summary — two-place decimal strings, the rate a fraction. */
export interface StoredVatSummaryRow {
  taxRate: string;
  netTotal: string;
  vatAmount: string;
  grossTotal: string;
}

/**
 * Invoice — a document issued against an order (feature 047). Immutable once
 * `status = 'ready'`; content changes only via a `correction` invoice. The
 * legacy `total` column is retained as an alias of `grossTotal` for back-compat
 * with the original commerce-init schema.
 */
@TransitivelyScoped('Order', 'orderId')
@Entity({ tableName: 'invoices' })
export class Invoice {
  [OptionalProps]?:
    | 'id'
    | 'createdAt'
    | 'updatedAt'
    | 'pdfAssetId'
    | 'status'
    | 'issuedAt'
    | 'saleDate'
    | 'paymentDueDate'
    | 'paymentMethod'
    | 'salesChannelId'
    | 'paidTotal'
    | 'originalInvoiceId'
    | 'correctionIdempotencyKey'
    | 'correctionReason'
    | 'correctionCause'
    | 'correctionWording'
    | 'primaryLanguage'
    | 'secondaryLanguage'
    | 'secondaryPaymentMethod'
    | 'secondaryCorrectionReason'
    | 'issuedLabels'
    | 'templateId'
    | 'sellerSnapshot'
    | 'buyerSnapshot'
    | 'ksefReferenceNumber'
    | 'ksefProcessedAt'
    | 'issuedBy'
    | 'emailedAt'
    | 'origin'
    | 'organizationId'
    | 'externalDocumentRef'
    | 'orderId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid', nullable: true })
  @Index()
  orderId?: string | null;

  @Property({ type: 'uuid', nullable: true })
  @Index()
  organizationId?: string | null;

  @Property({ type: 'string', length: 16 })
  @Index()
  origin: 'platform' | 'erp_import' = 'platform';

  @Property({ type: 'json', nullable: true })
  externalDocumentRef?: ExternalDocumentRef | null;

  @Property({ type: 'uuid', nullable: true })
  @Index()
  salesChannelId?: string | null;

  @Property({ type: 'string', length: 16 })
  @Index()
  kind!: 'proforma' | 'invoice' | 'correction' | 'wz';

  @Property({ type: 'string', length: 64 })
  @Unique()
  number!: string;

  @Property({ type: 'datetime' })
  issuedAt: Date = new Date();

  /**
   * Issue #3424 — the day the document is dated: `issuedAt` in the sales channel's time zone when it
   * was issued. `null` on a document issued before the column and on an imported one, whose day is
   * the UTC one it has printed. Read it through `documentDayOf`.
   */
  @Property({ type: 'date', nullable: true })
  issuedOn?: string | null;

  @Property({ type: 'date', nullable: true })
  saleDate?: string | null;

  @Property({ type: 'date', nullable: true })
  paymentDueDate?: string | null;

  @Property({ type: 'string', length: 64, nullable: true })
  paymentMethod?: string | null;

  /** Issue #2556 — the payment method's name in `secondaryLanguage`. */
  @Property({ type: 'string', length: 64, nullable: true })
  secondaryPaymentMethod?: string | null;

  /**
   * Issue #2556 — the languages the document was issued in, never changed later: the seller's, and
   * the buyer's when it is another one. A correction has those of the invoice it corrects. `null` on
   * a document issued before and on an imported one, which are printed in Polish only.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  primaryLanguage?: string | null;

  @Property({ type: 'string', length: 16, nullable: true })
  secondaryLanguage?: string | null;

  /** Issue #2556 — `correctionReason` in `secondaryLanguage`. */
  @Property({ type: 'text', nullable: true })
  secondaryCorrectionReason?: string | null;

  /**
   * Issue #2556 — the labels of the PDF in the document's languages, with the shop's own overrides,
   * as they read when it was issued. The PDF is rendered on every download, so a translation
   * changed later, or a language switched off, must not change a document that was already sent.
   * `null` on a document issued before the column and on an imported one, which read them live.
   */
  @Property({ type: 'json', nullable: true })
  issuedLabels?: StoredInvoiceLabels | null;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  netTotal?: string | null;

  @Property({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  taxTotal?: string | null;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  total!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  paidTotal: string = '0';

  @Property({ type: 'uuid', nullable: true })
  originalInvoiceId?: string | null;

  /**
   * The caller's key for a correction, unique among the rows that carry one
   * (D-91). A return settlement passes its return case id, so a retried
   * settlement is answered with the document the first attempt issued instead
   * of a second one. Null on every invoice issued without a key — every
   * `proforma`, every `invoice`, and every correction issued by hand.
   */
  @Property({ type: 'string', length: 64, nullable: true })
  correctionIdempotencyKey?: string | null;

  /**
   * Issue #2820 — on a correction, why it corrects: its line reasons without
   * the products, in the document's language, joined and shortened to 256
   * characters. Every correction issued from 0.117.0 on has one; null only on
   * every other kind and on a correction issued before 0.117.0 (no backfill).
   */
  @Property({ type: 'string', length: 256, nullable: true })
  correctionReason?: string | null;

  /** Issue #2820 — on a correction, what caused it. Null as `correctionReason` is. */
  @Property({ type: 'string', length: 16, nullable: true })
  correctionCause?: CorrectionCause | null;

  /**
   * Issue #3282 — the wording the correction was issued with. A PDF is rendered
   * anew on every download, so this is what keeps an issued document's print:
   * null on every correction issued before the column, and on every other kind.
   * Read it through `correctionWordingOf`.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  correctionWording?: CorrectionWording | null;

  @Property({ type: 'uuid', nullable: true })
  templateId?: string | null;

  /**
   * Issue #417 — the per-rate VAT summary the document was issued with, as
   * two-place decimal strings; `null` for one issued before 0.108.0 or imported,
   * whose summary is derived from its stored lines as it was then.
   */
  @Property({ type: 'json', nullable: true })
  vatSummary?: StoredVatSummaryRow[] | null;

  @Property({ type: 'json', nullable: true })
  sellerSnapshot?: SellerCompanyData | null;

  @Property({ type: 'json', nullable: true })
  buyerSnapshot?: InvoiceBuyer | null;

  /**
   * The invoice's number in KSeF and when KSeF processed it — **this module's
   * columns, and staying here** (`specs/134-paid-module-extraction/` T067).
   *
   * KSeF is Poland's statutory e-invoicing clearing system, not a vendor.
   * Whether and when an invoice reached it is a fact about the invoice, written
   * by whichever module delivered it: the `ksef` module submitting directly
   * (`recordKsefAssignment`), or an accounting vendor behind `invoice_ledger`
   * submitting on the operator's behalf (`invoiceKsefAssignmentPort`). An
   * operator's own finance system reads the same fields through the invoice API.
   *
   * The `ksef` prefix names the clearing system, not the module of that name,
   * so these are not coupling to it and do not leave with it. Do not move,
   * rename or drop them to "finish" that module's extraction;
   * `packages/contracts/src/statutory-ksef-state.test.ts` is the guard.
   */
  @Property({ type: 'string', length: 128, nullable: true })
  ksefReferenceNumber?: string | null;

  @Property({ type: 'datetime', nullable: true })
  ksefProcessedAt?: Date | null;

  @Property({ type: 'string', length: 128, nullable: true })
  issuedBy?: string | null;

  /**
   * Issue #3448 — when the document's e-mail was last sent, or taken up to be sent. The proforma of
   * a placed order, and a document whose vendor reports its number again (issue #3513), is
   * e-mailed only while it is empty, so a repeated event sends no second one.
   * Empty on a document sent before this column existed.
   */
  @Property({ type: 'datetime', nullable: true })
  emailedAt?: Date | null;

  @Property({ type: 'uuid', nullable: true })
  pdfAssetId?: string | null;

  @Property({ type: 'string', length: 16 })
  @Index()
  status: 'pending' | 'ready' | 'cancelled' = 'pending';

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
