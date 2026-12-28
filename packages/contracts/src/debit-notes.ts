import { z } from 'zod';
import { calendarDateSchema, isoDateTimeSchema, uuidSchema } from './common.js';
import { invoiceBuyerSchema, sellerCompanyDataSchema } from './invoices.js';
import { paginationSchema } from './pagination.js';

/**
 * Debit notes ("nota księgowa (obciążeniowa)") — issue #2787 (PR 3).
 *
 * An amount an operator withholds on a return and declares as **damages** or a
 * contractual penalty is outside VAT: the corrective invoice credits the goods
 * in full, and the amount is documented by a debit note, settled by set-off
 * against the refund. `invoices` issues it, as a separate aggregate: it is not
 * an `InvoiceKind`, it is never listed among invoices, it reaches no invoice
 * ledger and no e-invoicing system, and it has its own number series.
 */

/** One line of a debit note as `returns` asks for it: one per order line that withheld damages. */
export interface DebitNoteLineInput {
  readonly orderItemId: string;
  /** The product's name as the return case recorded it. */
  readonly productName: string;
  /** The damages withheld on the line, gross, a two-place decimal string above 0. */
  readonly amount: string;
  /**
   * What was withheld, in the operator's words; empty once erased with the
   * customer's data, and the note then states a generic wording.
   */
  readonly reason: string;
}

/** What a return case's debit note is issued from. */
export interface DebitNoteInput {
  /** The case: the idempotency key, so a case never has two notes. */
  readonly returnCaseId: string;
  readonly orderId: string;
  readonly currency: string;
  /** The case's RMA number, named on the note; `null` when the case has none. */
  readonly rmaNumber: string | null;
  /** The day the case was settled, `YYYY-MM-DD` in the shop's time zone: the day of the set-off. */
  readonly settledOn: string;
  /**
   * The parcel was refused and never delivered: what was withheld is damages
   * or a penalty for not taking delivery, and each line says so (accountant's
   * ruling of 2026-12-21). Absent: delivered goods given back.
   */
  readonly deliveryRefused?: true;
  readonly lines: readonly DebitNoteLineInput[];
}

/** The note issued — or, asked for again, the one already issued for the case. */
export interface DebitNoteResult {
  id: string;
  number: string;
}

/**
 * Container name: `debitNotePort`. Owner: `invoices`.
 *
 * Issues the debit note a return case's damages are documented by. Both
 * methods take the same input; `issueForReturn` is idempotent by
 * `returnCaseId` — asked again, it answers the note already issued.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. `returns` declares the edge `degrades-without`: it decides
 * presence before it asks, records the note `unavailable` and lets the
 * settlement stand, so damages never block a refund.
 */
export interface DebitNotePort {
  /**
   * Refuse, writing nothing, what {@link issueForReturn} would refuse for the
   * same input: a note with no line or no amount (`DEBIT_NOTE_EMPTY`), or a
   * seller with no company data (`INVOICE_SELLER_DATA_MISSING`), or a note
   * already issued for the case with other line amounts or another total
   * (`DEBIT_NOTE_AMOUNT_CHANGED`, issue #2903). A settlement asks before any
   * money moves.
   */
  validateForReturn(input: DebitNoteInput): Promise<void>;
  /**
   * Issue #2903 — refuse, writing nothing, a settlement of a return case that
   * withholds no damages while a note is already issued for the case: one
   * issued by an earlier attempt whose commit failed. The refusal is
   * `DEBIT_NOTE_AMOUNT_CHANGED`, with `requestedTotal` `0.00` and no
   * `requestedLines`. A case with no note answers nothing. A settlement that
   * withholds damages asks {@link validateForReturn} instead, which keeps
   * refusing a first note with no line as `DEBIT_NOTE_EMPTY`.
   */
  validateNoNoteForReturn(returnCaseId: string): Promise<void>;
  /**
   * Issue the case's note, or answer the one already issued for it when its
   * amounts are the input's; other amounts are refused as
   * {@link validateForReturn} refuses them.
   */
  issueForReturn(input: DebitNoteInput): Promise<DebitNoteResult>;
  /**
   * Issue #3284 — e-mail the case's note to the buyer of its order, when the
   * operator has documents mailed on issue. Asked once the case is settled with
   * the note recorded on it, because the e-mail says that its amount was
   * already deducted. Asked again, it sends nothing new; a case without a note
   * has nothing to send.
   *
   * Issue #3513 — answers once the mail server has it, and fails when the e-mail
   * could not be sent and is worth another attempt: ask from a job that is tried
   * again, never from a request.
   *
   * `buyerReadsReturn` — whether that buyer can open the return in the
   * storefront. Otherwise the e-mail has no link, and always carries the PDF.
   */
  emailForReturn(input: { returnCaseId: string; buyerReadsReturn: boolean }): Promise<void>;
}

/** One line of an issued debit note: no quantity, no VAT. */
export const debitNoteLineSchema = z.object({
  ordinal: z.number().int().positive(),
  /** The order line the damages were withheld on; `null` when it is no longer known. */
  orderItemId: uuidSchema.nullable(),
  /** The line's text, written in the note's primary language at issue. */
  name: z.string(),
  /** The line's text in the note's second language; `null` or absent when it has none or it is the same. */
  secondaryName: z.string().nullable().optional(),
  /** Gross, above 0. */
  amount: z.number().finite().positive(),
});
export type DebitNoteLine = z.infer<typeof debitNoteLineSchema>;

/** `GET /api/v1/admin/debit-notes/:id` — a debit note as issued. */
export const debitNoteSchema = z.object({
  id: uuidSchema,
  number: z.string(),
  orderId: uuidSchema,
  /** The order's business id; `null` when the order can no longer be read. */
  orderBusinessId: z.string().nullable(),
  returnCaseId: uuidSchema,
  /** The case's RMA number, as the note names it. */
  returnReference: z.string().nullable(),
  salesChannelId: uuidSchema.nullable(),
  issuedAt: isoDateTimeSchema,
  /** Issue #3424 — the day the note is dated, in its sales channel's time zone. Always sent. */
  issuedOn: calendarDateSchema.optional(),
  /** The day of the set-off against the refund: the day the case was settled. */
  settledOn: calendarDateSchema,
  /**
   * Issue #3389 — the languages the note was issued in: those of the VAT invoice it refers to, else
   * those the order's invoice would have. `null` on a note issued before, printed in Polish only.
   */
  primaryLanguage: z.string().nullable().optional(),
  secondaryLanguage: z.string().nullable().optional(),
  currency: z.string().length(3),
  total: z.number().finite().positive(),
  /** The order's VAT invoice and the case's correction, when they existed at issue. */
  invoiceId: uuidSchema.nullable(),
  invoiceNumber: z.string().nullable(),
  correctionId: uuidSchema.nullable(),
  correctionNumber: z.string().nullable(),
  seller: sellerCompanyDataSchema,
  buyer: invoiceBuyerSchema,
  lines: z.array(debitNoteLineSchema),
});
export type DebitNote = z.infer<typeof debitNoteSchema>;

/** One row of `GET /api/v1/admin/debit-notes`. */
export const adminDebitNoteListItemSchema = z.object({
  id: uuidSchema,
  number: z.string(),
  orderId: uuidSchema,
  orderBusinessId: z.string().nullable(),
  returnCaseId: uuidSchema,
  returnReference: z.string().nullable(),
  issuedAt: isoDateTimeSchema,
  /** Issue #3424 — the day the note is dated, in its sales channel's time zone. Always sent. */
  issuedOn: calendarDateSchema.optional(),
  currency: z.string().length(3),
  total: z.number().finite(),
});
export type AdminDebitNoteListItem = z.infer<typeof adminDebitNoteListItemSchema>;

export const adminDebitNoteListResponseSchema = z.object({
  data: z.array(adminDebitNoteListItemSchema),
  pagination: paginationSchema,
});
export type AdminDebitNoteListResponse = z.infer<typeof adminDebitNoteListResponseSchema>;

/** `GET /api/v1/admin/debit-notes` — newest first, a page at a time, by order or by return case. */
export const adminDebitNotesListQuerySchema = z.object({
  'filter[orderId]': uuidSchema.optional(),
  'filter[returnCaseId]': uuidSchema.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().positive().max(200).optional(),
});
export type AdminDebitNotesListQuery = z.infer<typeof adminDebitNotesListQuerySchema>;
