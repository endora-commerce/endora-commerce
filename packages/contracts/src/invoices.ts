import type { OrderRecord } from './orders.js';
import { z } from 'zod';
import { calendarDateSchema, isoDateTimeSchema, uuidSchema } from './common.js';
import { twoDecimalAmountString } from './money-input.js';
import { paginationSchema } from './pagination.js';

/**
 * Invoices (FR-080 + feature 047-invoices-module). Produces proforma, VAT
 * invoice, and corrective (credit-note) PDFs against orders. The binary
 * download happens at `GET /orders/:id/invoices/:invoiceId/pdf` (customer) and
 * `GET /admin/invoices/:id/pdf` (admin); this file defines the JSON metadata,
 * the seller/company settings shape, the line/VAT-summary snapshots, and the
 * WYSIWYG template metadata.
 */

export const invoiceKindSchema = z.enum(['proforma', 'invoice', 'correction', 'wz']);
export type InvoiceKind = z.infer<typeof invoiceKindSchema>;

/**
 * Issue #2820 — what caused a corrective invoice: goods returned (`return`), a
 * complaint settled with a price reduction (`complaint`), a parcel refused and
 * never delivered (`refused_parcel`), or more than one of them (`mixed`, such
 * as a line returned in full after a complaint).
 */
export const correctionCauseSchema = z.enum(['return', 'complaint', 'refused_parcel', 'mixed']);
/** The values of {@link CorrectionCause}. */
export const CORRECTION_CAUSES = correctionCauseSchema.options;
/**
 * What caused a corrective invoice ({@link correctionCauseSchema}). `null` on a
 * correction issued before 0.117.0, which stored none.
 *
 * @extensible unknown values: treat the correction as mixed and read its correctionReason.
 */
export type CorrectionCause = z.infer<typeof correctionCauseSchema>;

/**
 * Issue #2820 — the longest document-level correction reason: the length a
 * structured e-invoice carries a correction's reason in.
 */
export const CORRECTION_REASON_MAX_LENGTH = 256;

/** Whether a row was issued by the platform or imported from an ERP connector. */
export const invoiceOriginSchema = z.enum(['platform', 'erp_import']);
export type InvoiceOrigin = z.infer<typeof invoiceOriginSchema>;

/** Sale-document kind carried inside {@link externalDocumentRefSchema}. */
export const erpSaleDocumentKindSchema = z.enum(['invoice', 'wz']);
export type ErpSaleDocumentKind = z.infer<typeof erpSaleDocumentKindSchema>;

/**
 * Stable identity for an ERP-imported sale document (feature 119, FR-087/FR-088).
 *
 * An imported document is identified by the pair `(system, externalId)`: the
 * source system it was imported from, and its id in that system. Ids from two
 * source systems come from unrelated id spaces, so the same `externalId` from
 * another `system` is another document (feature 134, T135; `research.md` D21).
 *
 * `system` is also the key an attachment fetch provider registers under
 * ({@link InvoiceAttachmentFetchRegistryPort}). It is open rather than a literal
 * since feature 134 (T065): a free contract that enumerates its connectors has
 * to be edited for every connector that is added, which is the coupling the
 * seam removes. `externalNumber` is the document number the source system
 * shows, when it has one.
 */
export const externalDocumentRefSchema = z.object({
  system: z.string().min(1).max(64),
  externalId: z.string().min(1).max(128),
  externalNumber: z.string().max(64).optional(),
  documentKind: erpSaleDocumentKindSchema,
});
export type ExternalDocumentRef = z.infer<typeof externalDocumentRefSchema>;

export const invoiceStatusSchema = z.enum(['pending', 'ready', 'cancelled']);
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>;

/** Whether the invoice email carries the PDF or a storefront download link. */
export const invoiceDeliveryModeSchema = z.enum(['attachment', 'link']);
export type InvoiceDeliveryMode = z.infer<typeof invoiceDeliveryModeSchema>;

/**
 * Seller (own company) data printed on every invoice. Stored as a JSON setting
 * (`invoices.seller.company_data`); the VAT/NIP lives in a separate
 * `invoices.seller.tax_id` setting but is surfaced together here at render time.
 */
export const sellerCompanyDataSchema = z.object({
  legalName: z.string().max(255),
  addressLine1: z.string().max(255),
  addressLine2: z.string().max(255).optional().default(''),
  postalCode: z.string().max(20),
  city: z.string().max(120),
  country: z.string().max(2).describe('ISO-3166-1 alpha-2 country code'),
  taxId: z.string().max(32).optional().default(''),
  bankName: z.string().max(160).optional().default(''),
  bankAccount: z.string().max(64).optional().default(''),
  swift: z.string().max(32).optional().default(''),
  email: z.string().max(320).optional().default(''),
  phone: z.string().max(32).optional().default(''),
});
export type SellerCompanyData = z.infer<typeof sellerCompanyDataSchema>;

/** Buyer (recipient) snapshot captured at issuance. */
export const invoiceBuyerSchema = z.object({
  name: z.string().max(255),
  taxId: z.string().max(32).optional().default(''),
  addressLine1: z.string().max(255).optional().default(''),
  addressLine2: z.string().max(255).optional().default(''),
  postalCode: z.string().max(20).optional().default(''),
  city: z.string().max(120).optional().default(''),
  country: z.string().max(2).optional().default(''),
});
export type InvoiceBuyer = z.infer<typeof invoiceBuyerSchema>;

/**
 * What an invoice line is, as the `invoices` module stores it
 * (`invoice_lines.line_kind`, issue #904). A `price_reduction` lowers the value
 * of goods the buyer keeps: on a proforma, a complaint refunded before it was
 * issued (issue #1364); a VAT invoice carries none (issue #2754). A `retained`
 * line is an amount withheld on a return (issue #854) and names no order item.
 */
export const invoiceLineKindSchema = z.enum([
  'goods',
  'delivery',
  'payment_surcharge',
  'discount',
  'price_reduction',
  'retained',
]);
export type InvoiceLineKind = z.infer<typeof invoiceLineKindSchema>;

/** One immutable invoice line, snapshotted from the order at issuance. */
export const invoiceLineSchema = z.object({
  ordinal: z.number().int().positive(),
  name: z.string().max(512),
  unit: z.string().max(32),
  /**
   * Issue #2556 — the name and the unit in the document's `secondaryLanguage`, for its print.
   * `null` when the document has one language or the text has none in the other. `name` and
   * `unit` are the primary language's, and the ones an export carries.
   */
  secondaryName: z.string().max(512).nullable().optional(),
  secondaryUnit: z.string().max(32).nullable().optional(),
  /**
   * On a correction or a proforma, a line with quantity 0 and a non-zero
   * `netValue` is a price reduction of goods listed on that document or on the
   * original it corrects: their value changed, not their quantity (issue
   * #885). On a proforma it is negative and taxed at the goods' rate: a
   * complaint refunded before the proforma was issued (issue #1364). A VAT
   * invoice never carries one: a complaint refunded before the first invoice
   * is documented by a corrective invoice issued straight after it (issue
   * #2754). Read its value from `netValue` / `grossValue`; `unitNetPrice` is
   * informational.
   */
  quantity: z.number().finite(),
  unitNetPrice: z.number().finite(),
  taxRate: z.number().finite().describe('Fractional VAT rate, e.g. 0.23 for 23%'),
  /**
   * Issue #926 — the discount the line carries, net (KSeF's `P_10`): `netValue`
   * is `quantity × unitNetPrice` less it. 0 on a line without one; absent from a
   * producer that states its discounts otherwise.
   */
  discountNet: z.number().finite().nonnegative().optional(),
  /** The line's net after its discount: what the VAT is charged on. */
  netValue: z.number().finite(),
  /**
   * The line's gross. Take a rate's VAT from the document's `vatSummary`, never
   * from `netValue` × `taxRate`: a rate with only the delivery and the payment
   * surcharge left counts its VAT from the gross (issue #3406), and there the
   * line's VAT is `grossValue` less `netValue`.
   */
  grossValue: z.number().finite(),
  /**
   * Issue #2663 — the order line this line was issued from, or `null` when it
   * names none (delivery, payment surcharge, discount, a `retained` amount).
   * A `price_reduction` line names, through `orderItemId`, the goods line it
   * reduces: the goods line with the same `orderItemId`, on the same document
   * or, for a correction, on the original it corrects. A correction's price
   * reduction (quantity 0, see `quantity`) names its goods line the same way;
   * its `lineKind` is `null` where it was issued before issue #904. Match on `orderItemId` rather than on
   * `name`, which a translation override can change. Optional: a producer
   * outside the `invoices` module may leave it out.
   */
  orderItemId: uuidSchema.nullable().optional(),
  /**
   * Issue #2663 — the line's stored kind ({@link invoiceLineKindSchema}).
   * `null` for a line issued before kinds were recorded (issue #904): on a
   * correction the goods, price-reduction and discount lines were the last to
   * record theirs. Such a line is told apart as before: by `orderItemId`,
   * `quantity` and the sign of `netValue`. A delivery or a payment surcharge is
   * one line per VAT rate it was charged at, so there may be several of a kind.
   * Optional, like `orderItemId`.
   */
  lineKind: invoiceLineKindSchema.nullable().optional(),
});
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;

/** Aggregation per VAT rate; reconciles with the invoice totals. */
export const vatSummaryRowSchema = z.object({
  taxRate: z.number().finite(),
  netTotal: z.number().finite(),
  vatAmount: z.number().finite(),
  grossTotal: z.number().finite(),
});
export type VatSummaryRow = z.infer<typeof vatSummaryRowSchema>;

export const invoiceSchema = z.object({
  id: uuidSchema,
  orderId: uuidSchema.nullable(),
  salesChannelId: uuidSchema.nullable(),
  kind: invoiceKindSchema,
  number: z.string(),
  status: invoiceStatusSchema,
  currency: z.string().length(3),
  issuedAt: isoDateTimeSchema,
  /**
   * Issue #3424 — the day the document is dated, in its sales channel's time zone. Always sent.
   * Read this, not the date part of `issuedAt`. A document imported from an ERP, and one issued
   * before the day was stored, has the UTC day of `issuedAt`.
   */
  issuedOn: calendarDateSchema.optional(),
  saleDate: z.string().nullable(),
  paymentDueDate: z.string().nullable(),
  paymentMethod: z.string().nullable(),
  netTotal: z.number().finite(),
  taxTotal: z.number().finite(),
  grossTotal: z.number().finite(),
  paidTotal: z.number().finite(),
  /**
   * What is still to pay: `max(0, grossTotal − paidTotal)` — never negative
   * (issue #428), and 0 on a correction that lowers the amount (issue #3282).
   */
  amountDue: z.number().finite(),
  /** What was paid above the gross: `max(0, paidTotal − grossTotal)` (issue #428). */
  overpayment: z.number().finite(),
  /** Legacy alias of grossTotal kept for back-compat with the original schema. */
  total: z.number().finite(),
  originalInvoiceId: uuidSchema.nullable(),
  templateId: uuidSchema.nullable(),
  pdfAssetId: uuidSchema.nullable(),
  ksefReferenceNumber: z.string().nullable(),
  ksefProcessedAt: isoDateTimeSchema.nullable(),
});
export type Invoice = z.infer<typeof invoiceSchema>;

/** Issue #3282 — the invoice a correction corrects, as its PDF names it. */
export const correctedInvoiceRefSchema = z.object({
  id: uuidSchema,
  number: z.string(),
  issuedAt: isoDateTimeSchema,
  /**
   * Issue #3424 — the day the document is dated, in its sales channel's time zone. Always sent.
   * Read this, not the date part of `issuedAt`. A document imported from an ERP, and one issued
   * before the day was stored, has the UTC day of `issuedAt`.
   */
  issuedOn: calendarDateSchema.optional(),
  /** Its own KSeF number, `null` until one is recorded. */
  ksefReferenceNumber: z.string().nullable(),
});
export type CorrectedInvoiceRef = z.infer<typeof correctedInvoiceRefSchema>;

/**
 * Issue #3282 — the wording a correction's PDF is printed in: `reduction` names
 * the corrected invoice and states the amount as a reduction. A correction
 * without one prints as it did before.
 */
export const correctionWordingSchema = z.enum(['reduction']);
export type CorrectionWording = z.infer<typeof correctionWordingSchema>;

export const invoiceDetailSchema = invoiceSchema.extend({
  /** Human-readable order business id (e.g. `ORD-…`); null if the order is gone. */
  orderBusinessId: z.string().nullable(),
  lines: z.array(invoiceLineSchema),
  vatSummary: z.array(vatSummaryRowSchema),
  seller: sellerCompanyDataSchema,
  buyer: invoiceBuyerSchema,
  /**
   * Issue #2820 — on a correction, why it corrects, as one text in the
   * document's language ({@link CORRECTION_REASON_MAX_LENGTH} characters at
   * most). Every correction issued from 0.117.0 on has one; `null` only on
   * any other kind and on a correction issued before 0.117.0.
   */
  correctionReason: z.string().max(CORRECTION_REASON_MAX_LENGTH).nullable().optional(),
  /** Issue #2820 — on a correction, what caused it; `null` as `correctionReason` is. */
  correctionCause: correctionCauseSchema.nullable().optional(),
  /** Issue #3282 — on a correction, the invoice it corrects; `null` on any other kind or when it names none. */
  correctedInvoice: correctedInvoiceRefSchema.nullable().optional(),
  /**
   * Issue #3282 — on a correction that lowers the amount, by how much, gross and
   * positive; `amountDue` is then 0. `null` on every other document, a
   * correction that raises the amount included.
   */
  reductionAmount: z.number().finite().nonnegative().nullable().optional(),
  /** Issue #3282 — what the PDF prints; `null` keeps the print from before the wording. */
  correctionWording: correctionWordingSchema.nullable().optional(),
  /**
   * Issue #2556 — the languages (BCP-47 tags) the document was issued in. The seller's comes
   * first; `secondaryLanguage` is the buyer's, printed beside it, and `null` on a document in one
   * language. Both `null`: issued before the two languages, printed in Polish only.
   */
  primaryLanguage: z.string().max(16).nullable().optional(),
  secondaryLanguage: z.string().max(16).nullable().optional(),
  /** Issue #2556 — `paymentMethod` and `correctionReason` in `secondaryLanguage`, or `null`. */
  secondaryPaymentMethod: z.string().nullable().optional(),
  secondaryCorrectionReason: z.string().max(CORRECTION_REASON_MAX_LENGTH).nullable().optional(),
});
export type InvoiceDetail = z.infer<typeof invoiceDetailSchema>;

/**
 * One row of `GET /api/v1/admin/invoices` (issue #599). A platform invoice
 * carries its order; an ERP-imported sale document may have none, and then
 * `orderId` and `orderBusinessId` are both `null`.
 */
export const adminInvoiceListItemSchema = z.object({
  id: uuidSchema,
  orderId: uuidSchema.nullable(),
  /** Human-readable order business id (e.g. `ORD-…`); null without an order or when it is gone. */
  orderBusinessId: z.string().nullable(),
  salesChannelId: uuidSchema.nullable(),
  kind: invoiceKindSchema,
  number: z.string(),
  issuedAt: isoDateTimeSchema,
  /**
   * Issue #3424 — the day the document is dated, in its sales channel's time zone. Always sent.
   * Read this, not the date part of `issuedAt`. A document imported from an ERP, and one issued
   * before the day was stored, has the UTC day of `issuedAt`.
   */
  issuedOn: calendarDateSchema.optional(),
  currency: z.string().length(3),
  /** The gross total. */
  total: z.number().finite(),
  status: invoiceStatusSchema,
  /** `status === 'ready'`: the PDF can be downloaded. */
  pdfReady: z.boolean(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type AdminInvoiceListItem = z.infer<typeof adminInvoiceListItemSchema>;

export const adminInvoiceListResponseSchema = z.object({
  data: z.array(adminInvoiceListItemSchema),
  pagination: paginationSchema,
});
export type AdminInvoiceListResponse = z.infer<typeof adminInvoiceListResponseSchema>;

/**
 * One row of `GET /api/v1/orders/:id/invoices` — a `ready` invoice of an order
 * the buyer may read (issue #599). `downloadHref` is the API path of its PDF.
 */
export const orderInvoiceListItemSchema = z.object({
  id: uuidSchema,
  kind: invoiceKindSchema,
  number: z.string(),
  issuedAt: isoDateTimeSchema,
  /**
   * Issue #3424 — the day the document is dated, in its sales channel's time zone. Always sent.
   * Read this, not the date part of `issuedAt`. A document imported from an ERP, and one issued
   * before the day was stored, has the UTC day of `issuedAt`.
   */
  issuedOn: calendarDateSchema.optional(),
  currency: z.string().length(3),
  /** The gross total. */
  total: z.number().finite(),
  downloadHref: z.string(),
});
export type OrderInvoiceListItem = z.infer<typeof orderInvoiceListItemSchema>;

export const orderInvoiceListResponseSchema = z.object({
  data: z.array(orderInvoiceListItemSchema),
});
export type OrderInvoiceListResponse = z.infer<typeof orderInvoiceListResponseSchema>;

/**
 * How the buyer pays an order placed with a bank transfer (issue #3291):
 *
 * - `proforma`: a proforma of the order is ready, and it says where to pay;
 * - `account`: no proforma, so the seller's account from the invoice settings of the order's sales
 *   channel, and the order's number as the title of the transfer;
 * - `sent_by_shop`: neither, so the shop has to send the details itself.
 */
export const orderTransferDetailsSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('proforma'), number: z.string() }),
  z.object({
    kind: z.literal('account'),
    /** Empty when the shop gave none. */
    bankName: z.string(),
    bankAccount: z.string().min(1),
    /** Empty when the shop gave none. */
    swift: z.string(),
    title: z.string(),
  }),
  z.object({ kind: z.literal('sent_by_shop') }),
]);
export type OrderTransferDetails = z.infer<typeof orderTransferDetailsSchema>;

/**
 * Container name: `orderTransferDetailsPort`. Owner: `invoices`.
 *
 * The same answer for a caller that writes to the buyer, such as `orders`' confirmation e-mail
 * (issue #3302). It says how to pay and not whether: the caller asks {@link orderAwaitsTransfer}
 * first, which needs nothing of `invoices`, and with this module off says itself that the shop
 * sends the details.
 */
export interface OrderTransferDetailsPort {
  forOrder(
    order: Pick<OrderRecord, 'id' | 'businessId' | 'salesChannelId'>,
    /**
     * Issue #3448 — `placed`: the order has just been placed and has committed. Where the shop
     * issues the proforma of such orders by itself, it is issued first and named. That it could
     * not be issued never makes the call throw.
     */
    options?: { readonly placed?: boolean },
  ): Promise<OrderTransferDetails>;
}

/** `GET /api/v1/orders/:id/transfer-details`; `null` when the order awaits no transfer of this buyer. */
export const orderTransferDetailsResponseSchema = z.object({ data: orderTransferDetailsSchema.nullable() });
export type OrderTransferDetailsResponse = z.infer<typeof orderTransferDetailsResponseSchema>;

/**
 * What `invoices` hands the document render port
 * (`specs/152-compare-pdf-template/contracts/invoice-document.md` §1–§2).
 *
 * `amountLocale` is the language of the amount in words: the document's primary
 * one, Polish for a document that stores none (issue #2556). The editor
 * preview's sample prints English.
 */
export const invoiceDocumentDataSchema = z.object({
  invoice: invoiceDetailSchema,
  amountLocale: z.enum(['pl', 'en']),
});
export type InvoiceDocumentData = z.infer<typeof invoiceDocumentDataSchema>;

/** WYSIWYG (Puck) invoice PDF template metadata. */
export const invoiceTemplateSchema = z.object({
  id: uuidSchema,
  code: z.string().max(180),
  name: z.string().max(200),
  salesChannelId: uuidSchema.nullable(),
  languages: z.array(z.string()),
  active: z.boolean(),
  isSystem: z.boolean(),
  version: z.number().int(),
});
export type InvoiceTemplate = z.infer<typeof invoiceTemplateSchema>;

/** Body for issuing an invoice/proforma against an order. */
export const issueInvoiceRequestSchema = z.object({
  kind: z.enum(['invoice', 'proforma']).default('invoice'),
  saleDate: z.string().optional(),
  paymentDueDate: z.string().optional(),
});
export type IssueInvoiceRequest = z.infer<typeof issueInvoiceRequestSchema>;

/**
 * `GET /api/v1/admin/orders/:orderId/invoices/email-on-issue`: whether the order's sales channel
 * e-mails a document to the customer when it is issued (`invoices.email.send_on_issue`).
 */
export const invoiceEmailOnIssueResponseSchema = z.object({ data: z.object({ enabled: z.boolean() }) });
export type InvoiceEmailOnIssueResponse = z.infer<typeof invoiceEmailOnIssueResponseSchema>;

/** Body for (re)sending the invoice email. */
export const sendInvoiceEmailRequestSchema = z.object({
  mode: invoiceDeliveryModeSchema.optional(),
});
export type SendInvoiceEmailRequest = z.infer<typeof sendInvoiceEmailRequestSchema>;

/**
 * Why the invoice e-mail did not go out (issue #103).
 *
 * The dispatcher has answered the first seven since #103; they only ever reached
 * a log. They are part of the API shape now because the operator who clicked
 * "issue" is the one person who can act on them (issue #149).
 */
export const invoiceEmailNotSentReasonSchema = z.enum([
  /** No transactional sender is wired in this composition. */
  'no_sender',
  /** The invoice, or the order behind it, could not be loaded. */
  'invoice_not_found',
  /** No recipient address could be resolved for the order. */
  'no_recipient',
  /** The operator switched the document's e-mail (`invoice_issued`, `proforma_issued`) off. */
  'deactivated',
  /** No mailer is wired behind the sender. */
  'no_transport',
  /** No template of the document's e-mail exists yet. */
  'no_definition',
  /** No mail server is configured: the message was only written to the server log (issue #186). */
  'logged',
  /** The send raised, and the issuance was kept (FR-029). */
  'failed',
]);
export type InvoiceEmailNotSentReason = z.infer<typeof invoiceEmailNotSentReasonSchema>;

/**
 * `POST /admin/invoices/:id/send-email` — the answer to an explicitly requested
 * re-send. The route has carried it since issue #103; it is written down here
 * because both admin surfaces used to announce "sent" over it (issue #149).
 */
export const sendInvoiceEmailResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: invoiceEmailNotSentReasonSchema }),
]);
export type SendInvoiceEmailResult = z.infer<typeof sendInvoiceEmailResultSchema>;

/**
 * What became of the send-on-issue e-mail an issuance triggered (issue #149).
 *
 * Three answers, and the middle one is the point: `not_requested` means the
 * operator switched send-on-issue off for this channel, which is a configured
 * choice and not a delivery that failed. Reading "no e-mail" out of a missing
 * field cannot tell those apart, which is how an issuance whose notification was
 * suppressed came back as a bare 201 saying "issued".
 *
 * A suppressed or failed e-mail never invalidates the issuance (FR-029): the
 * invoice is a legal document that was drawn, numbered and stored, so this
 * rides **alongside** a 201 rather than turning it into an error.
 */
export const issueInvoiceEmailOutcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('sent') }),
  z.object({ status: z.literal('not_requested') }),
  z.object({ status: z.literal('not_sent'), reason: invoiceEmailNotSentReasonSchema }),
]);
export type IssueInvoiceEmailOutcome = z.infer<typeof issueInvoiceEmailOutcomeSchema>;

/**
 * `POST /admin/orders/:orderId/invoices` — the issued document plus what became
 * of its notification. `email` is a sibling of `data`, the way `pagination` is
 * on a collection: it describes the action, not the invoice, and the invoice
 * detail shape stays identical on every surface that reads one.
 */
export const issueInvoiceResponseSchema = z.object({
  data: invoiceDetailSchema,
  email: issueInvoiceEmailOutcomeSchema,
  /**
   * Issue #2754 — on a VAT invoice, the corrections issued straight after it
   * for the order's complaints settled before it, and those that could not be
   * issued, each by its return case. A failed one never invalidates the
   * invoice: it rides alongside the 201, as `email` does, and the operator
   * issues it from the return case. Absent on a proforma, and when `returns`
   * is off. A failure that belongs to no one case — the call into `returns`
   * itself refused, `MODULE_DISABLED` when `returns` was switched off in
   * between — is one entry with `returnCaseId: null`: the invoice still stands.
   */
  corrections: z
    .object({
      issued: z.array(z.object({ returnCaseId: uuidSchema, invoiceId: uuidSchema, number: z.string() })),
      failed: z.array(z.object({ returnCaseId: uuidSchema.nullable(), code: z.string() })),
    })
    .optional(),
});
export type IssueInvoiceResponse = z.infer<typeof issueInvoiceResponseSchema>;
/** The corrections an issued VAT invoice reports (issue #2754). */
export type IssuedInvoiceCorrections = NonNullable<IssueInvoiceResponse['corrections']>;

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process surface `invoices` publishes to the two modules that read it
// (feature 075, Phase P) — `orders` and `ksef`.
// ---------------------------------------------------------------------------

/**
 * An invoice as it crosses a module boundary — a plain shape, never the ORM
 * entity (FR-011). Every money column stays a decimal string: these are VAT
 * documents, and a `number` cannot round-trip one.
 */
export interface InvoiceRecord {
  id: string;
  orderId: string | null;
  salesChannelId: string | null;
  kind: InvoiceKind;
  /**
   * Issued by the platform, or imported from an ERP connector (feature 119).
   * Issue #2819 — `returns` makes a correction mandatory only after a VAT
   * invoice the platform issued.
   */
  origin: InvoiceOrigin;
  number: string;
  issuedAt: Date;
  /** Issue #3424 — the day the document is dated (`YYYY-MM-DD`), as `documentDayOf` reads it. Always given; read this, not the date part of `issuedAt`. */
  issuedOn?: string;
  /** ISO date (no time) — the tax point, which is not the issue timestamp. */
  saleDate: string | null;
  paymentDueDate: string | null;
  paymentMethod: string | null;
  currency: string;
  netTotal: string | null;
  taxTotal: string | null;
  total: string;
  paidTotal: string;
  /** Set on a `correction`: the document this one credits. */
  originalInvoiceId: string | null;
  /**
   * Issue #2820 — on a `correction`, why it corrects: one text in the
   * document's language, {@link CORRECTION_REASON_MAX_LENGTH} characters at
   * most. Every correction issued from 0.117.0 on has one; `null` only on
   * any other kind and on a correction issued before 0.117.0.
   */
  correctionReason?: string | null;
  /** Issue #2820 — on a `correction`, what caused it; `null` as `correctionReason` is. */
  correctionCause?: CorrectionCause | null;
  templateId: string | null;
  ksefReferenceNumber: string | null;
  ksefProcessedAt: Date | null;
  issuedBy: string | null;
  pdfAssetId: string | null;
  status: InvoiceStatus;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Container name: `invoiceReadPort`. Owner: `invoices`.
 *
 * Four inbound sites read the entity: `orders` listing an order's invoices on
 * the order screen and again at cancellation, and `ksef` resolving the invoice
 * behind a submission — twice, once from its entity file, where the read is a
 * `@TransitivelyScoped` tenancy classification rather than a query and needs
 * its own remedy (R-05).
 *
 * The seller and buyer snapshots are deliberately absent. They are the
 * document's own frozen copy of two other modules' rows; no cross-module
 * caller reads them, and publishing them would invite one to.
 */
export interface InvoiceReadPort {
  findById(id: string): Promise<InvoiceRecord | null>;
  findByIds(ids: readonly string[]): Promise<InvoiceRecord[]>;
  /**
   * The document number is the operator's handle on an invoice — `ksef` filters
   * its submission list by it — so the lookup is published rather than left as
   * a second module's query over this one's unique index.
   */
  findByNumber(number: string): Promise<InvoiceRecord | null>;
  /** An order's invoices, newest first. */
  listForOrder(orderId: string): Promise<InvoiceRecord[]>;
  /** Several orders' invoices at once, for a list screen. */
  listForOrders(orderIds: readonly string[]): Promise<InvoiceRecord[]>;
}

/** One line of a bulk PDF — enough to identify the document it renders. */
export interface InvoicePdfLine {
  invoiceNumber: string;
  total: string;
  currency: string;
}

/**
 * Container name: `invoicePdfPort`. Owner: `invoices`.
 *
 * **A port, although the two builders behind it are pure**, and the exception
 * is worth stating because FR-013's test does not settle it. "Does switching
 * the owner off change the answer?" asks whether the *bytes* would differ, and
 * they would not. The question that decides this one is Constitution XVII's:
 * should the platform produce an invoice document for a business that has
 * switched invoicing off? An order screen offering an invoice PDF is a surface
 * the module owns, and a surface a switched-off module owns must disappear.
 *
 * `hashPassword` is the contrast, and it is the right one: it is
 * platform-generic, reachable from five modules and the dev seed, and nobody
 * would call hashing "an `auth` surface". A VAT document is an `invoices`
 * surface.
 *
 * Returns `Uint8Array` rather than Node's `Buffer` so this package stays free
 * of Node types — it is imported by the admin SPA and the storefront too.
 */
export interface InvoicePdfPort {
  /**
   * The PDF of one issued document, rendered from its invoice template — the
   * same path the admin and the per-invoice customer downloads take
   * (issue #1341). Rejects when no document has that id.
   */
  renderInvoice(invoiceId: string): Promise<Uint8Array>;
  /**
   * A stub one-page PDF carrying the number and the total only. No route
   * serves it since issue #1341; `renderInvoice` takes an issued invoice id.
   *
   * @deprecated since 0.114.0; use {@link InvoicePdfPort.renderInvoice} instead.
   */
  renderMinimal(params: { invoiceNumber: string; total: string; currency: string }): Uint8Array;
  renderBulk(invoices: readonly InvoicePdfLine[]): Uint8Array;
}

export const INVOICE_NUMBERING_HOST_PORT = 'invoiceNumberingHostPort' as const;
export const INVOICE_PAID_HOST_PORT = 'invoicePaidHostPort' as const;
export const INVOICE_COPY_HOST_PORT = 'invoiceCopyHostPort' as const;
export const INVOICE_KSEF_ASSIGNMENT_PORT = 'invoiceKsefAssignmentPort' as const;

/**
 * Container name: `invoiceNumberingHostPort`. Owner: `invoices`.
 * Ledger vendor number wait (mode B) → ready + unique number.
 */
export interface InvoiceNumberingHostPort {
  applyVendorAssignedNumber(invoiceId: string, number: string): Promise<void>;
}

/**
 * Container name: `invoicePaidHostPort`. Owner: `invoices`.
 * Infakt `invoice_paid` stamps paidTotal only. Never Payments. A correction that
 * lowers the amount is not stamped: the message is recorded on it (issue #3306).
 */
export interface InvoicePaidHostPort {
  recordPaidFromLedger(invoiceId: string): Promise<void>;
}

/**
 * Container name: `invoiceKsefAssignmentPort`. Owner: `invoices`.
 * Native ksef and Infakt delegated KSeF success both call this. Idempotent
 * same number; 409 on a different number.
 */
export interface InvoiceKsefAssignmentPort {
  recordKsefAssignment(
    invoiceId: string,
    assignment: { ksefReferenceNumber: string; ksefProcessedAt: Date },
  ): Promise<void>;
}

/**
 * Container name: `invoiceCopyHostPort`. Owner: `invoices`.
 * Ledger / Infakt VAT copy: buyer snapshot and lines, never a catalog write.
 */
export interface InvoiceCopyRecord {
  invoiceId: string;
  organizationId: string;
  number: string;
  kind: InvoiceKind;
  salesChannelId: string | null;
  currency: string;
  saleDate: string | null;
  paymentDueDate: string | null;
  paymentMethod: string | null;
  /** Set on a `correction`: the VAT document this one credits. */
  originalInvoiceId: string | null;
  buyer: InvoiceBuyer;
  lines: InvoiceLine[];
}

export interface InvoiceCopyHostPort {
  getById(invoiceId: string): Promise<InvoiceCopyRecord | null>;
}

// ---------------------------------------------------------------------------
// Domain events — `invoice.issued.v1`, `invoice.corrected.v1`
// ---------------------------------------------------------------------------
//
// Raised by this module and read by whoever subscribes: `invoice_ledger`
// routes them to an accounting vendor, and `ksef` submits them to the national
// clearing system. They were declared in the KSeF vendor file until feature
// 134's T062 (`specs/134-paid-module-extraction/research.md` §C.4): the payload
// of an event is the contract of the module that raises it, so a subscriber
// never has to read another subscriber's contract to understand it.
//
// Both describe the fields a subscriber reads. The emitter also sends the
// `eventId` / `occurredAt` envelope every in-process event carries, which a
// subscriber's parse ignores.

/** `invoice.issued.v1` payload, emitted when `invoices` issues a VAT invoice or a proforma. */
export const invoiceIssuedEventSchema = z.object({
  invoiceId: z.string().uuid(),
  orderId: z.string().uuid(),
  kind: z.enum(['invoice', 'proforma']),
  salesChannelId: z.string().uuid().nullable(),
});
export type InvoiceIssuedEvent = z.infer<typeof invoiceIssuedEventSchema>;

/** `invoice.corrected.v1` payload, emitted when `invoices` issues a corrective invoice. */
export const invoiceCorrectedEventSchema = z.object({
  invoiceId: z.string().uuid(),
  originalInvoiceId: z.string().uuid().nullable(),
  orderId: z.string().uuid(),
  salesChannelId: z.string().uuid().nullable(),
  /**
   * Issue #2820 — why the correction corrects, as one text in the document's
   * language, {@link CORRECTION_REASON_MAX_LENGTH} characters at most: what a
   * structured e-invoice states as the correction's reason. Absent from a
   * payload emitted before 0.117.0; every correction issued from then on
   * carries one.
   */
  correctionReason: z.string().max(CORRECTION_REASON_MAX_LENGTH).nullable().optional(),
  /** Issue #2820 — what caused the correction. Absent from a payload emitted before 0.117.0. */
  correctionCause: correctionCauseSchema.nullable().optional(),
});
export type InvoiceCorrectedEvent = z.infer<typeof invoiceCorrectedEventSchema>;

// ---------------------------------------------------------------------------
// Contributed invoice template blocks (feature 134, T063 and T126)
// ---------------------------------------------------------------------------
//
// An invoice template block another module declares is rendered, described
// and enriched by that module, which registers it into `invoices`' own
// `invoicePdfBlockRegistry` from its composition root. `invoices` renders its
// own blocks and walks the registry for the rest, skipping a contributor that
// is not present (`specs/134-paid-module-extraction/research.md` D11, D12 and
// D16 §2(e)). Before this seam the one such block, `ksef.InvoiceSection`, was
// declared by `ksef` and seeded, rendered and described by `invoices`, and its
// verification data reached the renderer only where a composition root wired
// the two together.

/** One configurable field of an invoice template block, as the builder descriptor serves it. */
export interface InvoiceTemplateBlockField {
  type: 'text' | 'textarea' | 'number' | 'select' | 'radio' | 'color';
  label: string;
  options?: Array<{ label: string; value: string | boolean | number }>;
}

/** What a contributed block tells the invoice template builder about itself. */
export interface InvoiceTemplateBlockDescription {
  readonly label: string;
  readonly fields: Readonly<Record<string, InvoiceTemplateBlockField>>;
}

/** A block another module renders onto the invoice PDF. */
export interface InvoicePdfBlockRegistration {
  /** The full block name, `<moduleId>.<LocalName>`, exactly as the contributor's manifest declares it. */
  readonly name: string;
  /** The declaring module. While it is not present the block is neither rendered nor described. */
  readonly moduleId: string;
  /**
   * `true` when this block prints the invoice's KSeF number itself
   * (`specs/134-paid-module-extraction/` T137, `research.md` D22 §3(a)). The
   * number is `invoices`' statutory data and is printed exactly once: while a
   * block with this flag is present **and placed** in the template being
   * rendered (present, for the built-in layout), `invoices`' own header row for
   * the number is suppressed; otherwise the header prints it.
   */
  readonly printsKsefReferenceNumber?: boolean;
  /** Label and field schema for the builder descriptor. */
  describe(): InvoiceTemplateBlockDescription;
  /**
   * Data the block needs beyond the invoice, read once per render — the KSeF
   * verification link, for instance. A rejection renders the block with
   * `null`: the data is an enrichment and never fails the document.
   */
  resolve?(invoiceId: string): Promise<unknown>;
  /**
   * One pdfmake content node. `props` are the stored block props (`{}` in the
   * built-in layout), and `resolved` is what {@link resolve} answered, or `null`.
   */
  render(input: {
    readonly props: Readonly<Record<string, unknown>>;
    readonly invoice: InvoiceDetail;
    readonly locale: string;
    readonly resolved: unknown;
  }): unknown;
}

/**
 * Container name: `invoicePdfBlockRegistry`. Owner: `invoices`.
 *
 * The registry of contributed PDF blocks. An ungated contribution registry: a
 * contributor pushes from its boot hook, and `invoices` skips the block of a
 * contributor that is not present on every render and descriptor read.
 */
export interface InvoicePdfBlockRegistryPort {
  register(registration: InvoicePdfBlockRegistration): void;
}

// ---------------------------------------------------------------------------
// Numbering — the pattern vocabulary and the collision shapes (feature 078, D-95)
// ---------------------------------------------------------------------------

/**
 * The tokens an invoice numbering pattern may contain. Everything else in a
 * pattern is literal text.
 *
 * `{channel}` renders the sales channel's `code`, uppercased and otherwise
 * verbatim. The code charset is `/^[a-z][a-z0-9_-]*$/`
 * (`salesChannelCreateBodySchema`), so uppercasing is injective and no two
 * channels can produce the same discriminator; the code is also immutable
 * (the update schema accepts it only when it repeats the current value), so a
 * number already rendered through `{channel}` can never be retroactively
 * invalidated by a rename.
 */
export const INVOICE_NUMBER_TOKENS = [
  'seq',
  'seq:N',
  'channel',
  'YYYY',
  'YY',
  'MM',
] as const;
export type InvoiceNumberToken = (typeof INVOICE_NUMBER_TOKENS)[number];

/** One channel's numbering series for one document kind. */
export interface NumberingSeries {
  readonly salesChannelId: string;
  readonly salesChannelCode: string;
  readonly salesChannelName: string;
  /** The *effective* pattern: the stored value, or the default when it is blank. */
  readonly pattern: string;
}

/** Two series that can render one and the same document number. */
export interface NumberPatternCollision {
  readonly a: NumberingSeries;
  readonly b: NumberingSeries;
  /** One string both series can render — the proof, for the log and for tests. */
  readonly example: string;
}

/**
 * Why a single pattern cannot number a series on its own. Today there is one
 * reason: a pattern with no sequence token renders one string for a whole
 * year, so it collides with itself on the second document.
 */
export type NumberPatternSequenceDefect = 'no_sequence_token';

// ---------------------------------------------------------------------------
// ERP-imported sale documents (feature 119, FR-086–FR-088)
// ---------------------------------------------------------------------------

export const ERP_SALE_DOCUMENT_WRITE_PORT = 'erpSaleDocumentWritePort' as const;

/**
 * Metadata for a source-system attachment registered on import; bytes arrive on
 * first download (FR-086). `externalAttachmentId` is the attachment's id in the
 * source system, unique within its document.
 */
export const erpSaleDocumentAttachmentInputSchema = z.object({
  externalAttachmentId: z.string().max(128),
  fileName: z.string().max(256),
  contentType: z.string().max(128).nullable().optional(),
});
export type ErpSaleDocumentAttachmentInput = z.infer<typeof erpSaleDocumentAttachmentInputSchema>;

export const erpSaleDocumentUpsertInputSchema = z.object({
  organizationId: uuidSchema,
  orderId: uuidSchema.nullable().optional(),
  externalDocumentRef: externalDocumentRefSchema,
  kind: invoiceKindSchema,
  number: z.string().max(64),
  currency: z.string().length(3),
  issuedAt: isoDateTimeSchema,
  saleDate: z.string().nullable().optional(),
  paymentDueDate: z.string().nullable().optional(),
  paymentMethod: z.string().max(64).nullable().optional(),
  // An integration's amounts: decimal strings with at most two places (issue #417),
  // trimmed first — surrounding whitespace was accepted before and is stored trimmed.
  netTotal: twoDecimalAmountString(z.string().trim()).nullable().optional(),
  taxTotal: twoDecimalAmountString(z.string().trim()).nullable().optional(),
  grossTotal: twoDecimalAmountString(z.string().trim()),
  paidTotal: twoDecimalAmountString(z.string().trim()).optional(),
  buyerSnapshot: invoiceBuyerSchema.nullable().optional(),
  attachments: z.array(erpSaleDocumentAttachmentInputSchema).optional(),
});
export type ErpSaleDocumentUpsertInput = z.infer<typeof erpSaleDocumentUpsertInputSchema>;

export const erpSaleDocumentUpsertResultSchema = z.object({
  invoiceId: uuidSchema,
  created: z.boolean(),
});
export type ErpSaleDocumentUpsertResult = z.infer<typeof erpSaleDocumentUpsertResultSchema>;

export const erpSaleDocumentAttachmentListItemSchema = z.object({
  id: uuidSchema,
  fileName: z.string(),
  contentType: z.string().nullable(),
  downloadHref: z.string(),
});
export type ErpSaleDocumentAttachmentListItem = z.infer<
  typeof erpSaleDocumentAttachmentListItemSchema
>;

export const erpSaleDocumentListItemSchema = z.object({
  id: uuidSchema,
  kind: invoiceKindSchema,
  number: z.string(),
  documentKind: erpSaleDocumentKindSchema,
  issuedAt: isoDateTimeSchema,
  /**
   * Issue #3424 — the day the document is dated: the UTC day of `issuedAt`, because an imported
   * document stores no day of its own. Always sent.
   */
  issuedOn: calendarDateSchema.optional(),
  currency: z.string(),
  total: z.number().finite(),
  orderId: uuidSchema.nullable(),
  attachments: z.array(erpSaleDocumentAttachmentListItemSchema),
});
export type ErpSaleDocumentListItem = z.infer<typeof erpSaleDocumentListItemSchema>;

/** `GET /api/v1/account/organization/invoices` — the Organization's ERP-imported sale documents (issue #599). */
export const erpSaleDocumentListResponseSchema = z.object({
  data: z.array(erpSaleDocumentListItemSchema),
});
export type ErpSaleDocumentListResponse = z.infer<typeof erpSaleDocumentListResponseSchema>;

/**
 * Container name: `erpSaleDocumentWritePort`. Owner: `invoices`.
 *
 * An importing connector calls this when it applies a sale document from its
 * source system (FR-087). `invoices` owns persistence and identifies a document
 * by `(externalDocumentRef.system, externalDocumentRef.externalId)`; the
 * connector owns the mapping from its source system and lazy attachment fetch
 * (FR-088). `upsertImportedDocument` validates its input against
 * {@link erpSaleDocumentUpsertInputSchema} and writes nothing when it does not
 * parse.
 */
export interface ErpSaleDocumentAttachmentContext {
  /** The imported document's `externalDocumentRef.system`. */
  system: string;
  /** The imported document's `externalDocumentRef.externalId`. */
  externalId: string;
  /** The attachment's id in the source system. */
  externalAttachmentId: string;
  fileName: string;
  contentType: string | null;
}

export interface ErpSaleDocumentWritePort {
  upsertImportedDocument(input: ErpSaleDocumentUpsertInput): Promise<ErpSaleDocumentUpsertResult>;
  resolveAttachmentContext(input: {
    invoiceId: string;
    attachmentId: string;
    organizationId: string;
  }): Promise<ErpSaleDocumentAttachmentContext | null>;
  /** Links fetched attachment bytes to an ERP-imported document (feature 119, FR-086). */
  linkAttachmentAsset(input: {
    invoiceId: string;
    attachmentId: string;
    organizationId: string;
    assetId: string;
    contentType?: string | null;
  }): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// ERP attachment fetch — the seam an importing connector contributes to
// (feature 134, T061; `specs/134-paid-module-extraction/research.md` D12)
// ---------------------------------------------------------------------------

export const INVOICE_ATTACHMENT_FETCH_REGISTRY = 'invoiceAttachmentFetchRegistry' as const;

/**
 * Fetches and stores the bytes of one attachment of an ERP-imported sale
 * document, on its first download (feature 119, FR-086). Answers the stored
 * asset, or `null` when the attachment cannot be fetched.
 *
 * Implemented by the connector that imported the document. `invoices` calls it
 * only through its own registry, after it has checked that the invoice and the
 * attachment belong to the calling organization.
 */
export interface InvoiceAttachmentFetchPort {
  ensureAttachmentBytes(input: {
    invoiceId: string;
    attachmentId: string;
    organizationId: string;
  }): Promise<{ assetId: string } | null>;
}

/** One contributed fetch provider, with the module that contributed it. */
export interface InvoiceAttachmentFetchRegistration {
  /** The `externalDocumentRef.system` value of the documents this provider serves. */
  readonly system: string;
  /** The contributing module; its effective presence is read on every download. */
  readonly moduleId: string;
  readonly provider: InvoiceAttachmentFetchPort;
}

/**
 * Container name: `invoiceAttachmentFetchRegistry`. Owner: `invoices`.
 *
 * A contribution registry: a connector registers its provider from a boot
 * hook, keyed by the source system it imports from. It is an ungated
 * registration, and `invoices` skips a provider whose module is not
 * effectively present, so the customer route answers the attachment as not
 * found rather than reaching a switched-off connector. A second provider for a
 * system that already has one is refused, not ordered.
 */
export interface InvoiceAttachmentFetchRegistryPort {
  register(registration: InvoiceAttachmentFetchRegistration): void;
}

/**
 * Issue #3424 — the day a document is dated: the stored one, else, for a document issued before it
 * was stored, the day in UTC, which is what that document has printed.
 */
export function documentDayOf(document: { issuedOn?: string | null | undefined; issuedAt: string | Date }): string {
  const { issuedAt } = document;
  return document.issuedOn ?? (typeof issuedAt === 'string' ? issuedAt : issuedAt.toISOString()).slice(0, 10);
}

/**
 * `GET /api/v1/admin/orders/:orderId/deferred-invoice` — the automatic VAT
 * invoice of the order that waits for a return to be settled (issue #2903), or
 * `null` when none does. It is issued by itself once the return is finished.
 */
export const deferredInvoiceSchema = z.object({
  /** `null` when a settlement was running at that moment, so which return it settles is not known. */
  returnCaseId: z.uuid().nullable(),
  returnReference: z.string().nullable(),
  /**
   * Why the last attempt was refused once no return was in the way: an error
   * code, `INVOICE_SELLER_DATA_MISSING` say. `null` while it waits for a return.
   */
  refusalCode: z.string().nullable(),
  /** When the invoice was first due; its sale date is this day. */
  since: z.iso.datetime(),
});
export type DeferredInvoice = z.infer<typeof deferredInvoiceSchema>;
export const deferredInvoiceResponseSchema = z.object({ data: deferredInvoiceSchema.nullable() });
export type DeferredInvoiceResponse = z.infer<typeof deferredInvoiceResponseSchema>;

/** What the seller's data lacks for a proforma the shop issues by itself (issue #3448). */
export const proformaMissingDataSchema = z.enum(['tax_id', 'company_data', 'bank_account']);
export type ProformaMissingData = z.infer<typeof proformaMissingDataSchema>;

/**
 * `GET /api/v1/admin/orders/:orderId/proforma-on-order` — why the shop issued no proforma for an
 * order it issues one for by itself: the seller's data `missing` in the order's sales channel.
 * `null` when nothing is missing, or the order is to have no such proforma.
 */
export const proformaOnOrderResponseSchema = z.object({
  data: z.object({ missing: z.array(proformaMissingDataSchema).min(1) }).nullable(),
});
export type ProformaOnOrderResponse = z.infer<typeof proformaOnOrderResponseSchema>;
