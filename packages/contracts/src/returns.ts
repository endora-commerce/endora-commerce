import { z } from 'zod';
import { BANK_ACCOUNT_NUMBER_INPUT_MAX } from './bank-account-number.js';
import { calendarDateSchema, isoDateTimeSchema, uuidSchema } from './common.js';
import { compareDecimals, moneyDifference, moneySum } from './money-decimal.js';
import { twoDecimalAmount } from './money-input.js';
import { lineQuantitySchema, ORDER_LINE_ITEMS_MAX, REQUEST_LINE_ITEMS_MAX } from './line-bounds.js';
import type { AggregateCommandOptions } from './aggregate-ports.js';
import type { OrderChargeLine } from './orders.js';
import { unmatchedPaymentSchema, type UnmatchedPayment } from './payments.js';

/**
 * Returns & Complaints (Refunds, RMA) — feature 046.
 *
 * Source-of-truth Zod schemas for the returns module boundary (admin + customer
 * APIs and the configurable workflow). Mirrors the orders module's contract
 * organization. TS types are inferred (`z.infer`), never hand-maintained.
 */

// ---------------------------------------------------------------------------
// Core enums
// ---------------------------------------------------------------------------

/** A case is either a withdrawal-style Return or a warranty Complaint. */
export const returnKindSchema = z.enum(['return', 'complaint']);
export type ReturnKind = z.infer<typeof returnKindSchema>;

/** Settlement resolution chosen by the admin. */
/**
 * `settled_outside` (`specs/180-off-platform-complaints/` FR-B33a, research R-19): a
 * case without a platform order settled the way the purchase was made — no money moves
 * through the platform, and an operator note says how.
 */
export const resolutionTypeSchema = z.enum(['refund', 'credit', 'replacement', 'repair', 'settled_outside']);
export type ResolutionType = z.infer<typeof resolutionTypeSchema>;

/**
 * The resolutions that settle a consumer withdrawal otherwise than by a refund
 * (issue #905, design D1). A consumer who withdraws is reimbursed by the same
 * means of payment unless they expressly agree otherwise (Directive 2011/83
 * art. 13(1)), so each needs the consumer's consent on record first.
 */
export const alternativeResolutionSchema = z.enum(['credit', 'replacement', 'repair']);
export type AlternativeResolution = z.infer<typeof alternativeResolutionSchema>;

/**
 * Who put the consent on record. `operator_recorded` is the only source today:
 * the consumer agrees by e-mail or telephone and an operator records it with
 * the evidence. `consumer_storefront` is reserved for a consumer's own click on
 * the storefront, should that be required later.
 */
export const alternativeConsentSourceSchema = z.enum(['operator_recorded', 'consumer_storefront']);
export type AlternativeConsentSource = z.infer<typeof alternativeConsentSourceSchema>;

/**
 * The consumer's consent to settle a withdrawal as `resolution` (issue #905,
 * design D1). `note` (the evidence) and `byAdminUserId` are the operator's:
 * the buyer's view of a case leaves both out.
 */
export const alternativeResolutionConsentSchema = z.object({
  resolution: alternativeResolutionSchema,
  /** When the consumer gave the consent, as the operator recorded it. */
  at: isoDateTimeSchema,
  note: z.string().optional(),
  byAdminUserId: uuidSchema.nullable().optional(),
  source: alternativeConsentSourceSchema,
});
export type AlternativeResolutionConsent = z.infer<typeof alternativeResolutionConsentSchema>;

/**
 * Where a consumer's refund goes when their payment cannot be returned the way it came, and their
 * consent to a transfer (issue #905), as a case's detail shows it. The number is masked in every
 * view; the whole one is `GET /api/v1/admin/returns/:id/refund-account`.
 */
export const refundAccountViewSchema = z.object({
  accountNumberMasked: z.string().nullable(),
  /** A number was sent with the withdrawal and not kept, because it was no valid one. */
  accountNumberRejected: z.boolean(),
  consent: z
    .object({
      at: isoDateTimeSchema,
      source: alternativeConsentSourceSchema,
      /** The operator's evidence and who recorded it; the buyer's view leaves both out. */
      note: z.string().optional(),
      byAdminUserId: uuidSchema.nullable().optional(),
    })
    .nullable(),
  /**
   * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
   * until 30 days after payout) — the operator's view, of a customer who deleted their account and
   * whose number is kept: until when; `null` = until 30 days after the payout, which is still to come.
   * Absent everywhere else.
   */
  keptAfterErasure: z.object({ until: isoDateTimeSchema.nullable() }).optional(),
});
export type RefundAccountView = z.infer<typeof refundAccountViewSchema>;

/**
 * `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept` (issue #905):
 * how many of the account's cases would keep their refund account number if it were erased now.
 */
export const refundAccountsKeptSchema = z.object({ count: z.number().int().nonnegative() });
export type RefundAccountsKept = z.infer<typeof refundAccountsKeptSchema>;

/** `GET /api/v1/admin/returns/:id/refund-account`: the whole number, an IBAN. Each read is audited. */
export const refundAccountSchema = z.object({ accountNumber: z.string().nullable() });
export type RefundAccount = z.infer<typeof refundAccountSchema>;

/** State of a recorded refund's money movement. */
export const settlementStateSchema = z.enum(['issued', 'pending_manual', 'failed']);
export type SettlementState = z.infer<typeof settlementStateSchema>;

/** Who bears the return shipping cost. */
export const returnCostBearerSchema = z.enum(['shop', 'customer']);
export type ReturnCostBearer = z.infer<typeof returnCostBearerSchema>;

/** Inspection outcome for a received line. */
export const inspectionOutcomeSchema = z.enum(['pending', 'passed', 'failed']);
export type InspectionOutcome = z.infer<typeof inspectionOutcomeSchema>;

/** Status code is a free-form machine identifier (the workflow is configurable). */
export const returnStatusCodeSchema = z.string().min(1).max(64);

// ---------------------------------------------------------------------------
// Status graph (workflow configuration — US3)
// ---------------------------------------------------------------------------

export const returnStatusSchema = z.object({
  code: returnStatusCodeSchema,
  name: z.record(z.string().min(2), z.string()),
  defaultName: z.string().min(1),
  isInitial: z.boolean(),
  isTerminal: z.boolean(),
  isSystem: z.boolean(),
  weight: z.number().int(),
  color: z.string(),
  /**
   * `specs/180-off-platform-complaints/` FR-A30: a transition into this status
   * e-mails the filing customer (`return_status_entered`). Ignored for
   * `authorized` and `rejected`, which send their dedicated e-mail — the write
   * refuses `true` on those two (`dedicated_email_status`). Filing a case is not
   * an entry into the initial status (D-2), so it never sends this e-mail.
   */
  notifyCustomerOnEntry: z.boolean(),
});
export type ReturnStatusDto = z.infer<typeof returnStatusSchema>;

export const returnTransitionSchema = z.object({
  fromStatusCode: returnStatusCodeSchema,
  toStatusCode: returnStatusCodeSchema,
  isSystem: z.boolean(),
});
export type ReturnTransitionDto = z.infer<typeof returnTransitionSchema>;

export const returnStatusGraphResponseSchema = z.object({
  statuses: z.array(returnStatusSchema.extend({ inUseCount: z.number().int().nonnegative() })),
  transitions: z.array(returnTransitionSchema),
});
export type ReturnStatusGraphResponse = z.infer<typeof returnStatusGraphResponseSchema>;

export const returnStatusCreateSchema = z.object({
  code: z.string().min(1).max(64).regex(/^[a-z0-9_]+$/, 'lowercase, digits, underscore only'),
  name: z.record(z.string().min(2), z.string()),
  defaultName: z.string().min(1).max(120),
  isTerminal: z.boolean().optional(),
  weight: z.number().int().optional(),
  color: z.string().max(16).optional(),
  notifyCustomerOnEntry: z.boolean().optional(),
});

export const returnStatusUpdateSchema = z.object({
  name: z.record(z.string().min(2), z.string()).optional(),
  defaultName: z.string().min(1).max(120).optional(),
  isTerminal: z.boolean().optional(),
  weight: z.number().int().optional(),
  color: z.string().max(16).optional(),
  notifyCustomerOnEntry: z.boolean().optional(),
});

export const returnTransitionsSetSchema = z.object({
  transitions: z.array(
    z.object({ fromStatusCode: returnStatusCodeSchema, toStatusCode: returnStatusCodeSchema }),
  ),
});

// ---------------------------------------------------------------------------
// Case + items
// ---------------------------------------------------------------------------

/**
 * Issue #2787 — what an amount withheld on a return line is, as the operator
 * classifies it at settlement:
 * - `fee` — part of the sale: it stays in the goods' value, with their VAT,
 *   and the correction names it;
 * - `damages` — damages or a contractual penalty: outside VAT, the correction
 *   credits the goods in full, and a debit note issued by `invoices` documents
 *   the amount, settled by set-off against the refund.
 *
 * Closed on purpose: a consumer handles both values.
 */
export const deductionKindSchema = z.enum(['fee', 'damages']);
export type DeductionKind = z.infer<typeof deductionKindSchema>;

/**
 * Issue #2787 — what became of a return case's debit note: `issued`; `failed`,
 * the settlement standing and the note to be issued again from the case; or
 * `unavailable`, `invoices` being off at settlement.
 */
export const debitNoteOutcomeSchema = z.enum(['issued', 'failed', 'unavailable']);
export type DebitNoteOutcome = z.infer<typeof debitNoteOutcomeSchema>;

/** Issue #2787 — the deduction a settled return line carries: its kind, the gross amount withheld, and why. */
export const returnCaseItemDeductionSchema = z.object({
  kind: deductionKindSchema,
  /** Gross, what was withheld below the line's effective default. */
  amount: z.number().finite(),
  /** The operator's words; `null` on a line settled before 0.117.0 or once erased. */
  reason: z.string().nullable(),
});
export type ReturnCaseItemDeduction = z.infer<typeof returnCaseItemDeductionSchema>;

export const returnCaseItemSchema = z.object({
  id: uuidSchema,
  /** `null` on a line of a case without a platform order (180 FR-B12). */
  orderItemId: uuidSchema.nullable(),
  /** `null` for a free-text model (180 FR-B12). */
  productId: uuidSchema.nullable(),
  productName: z.string(),
  quantity: z.number().int().positive(),
  reasonId: uuidSchema.nullable(),
  /** Issue #3800 — the reason in the buyer's language, one switched off since included. The buyer's view only. */
  reasonLabel: z.string().optional(),
  description: z.string().nullable(),
  inspectionOutcome: inspectionOutcomeSchema.nullable(),
  defaultRefundAmount: z.number().finite(),
  approvedRefundAmount: z.number().finite(),
  /**
   * Feature 155 (owner ruling R1) — whether the order line was returnable when
   * it was bought, as recorded at placement (`OrderReturnContextLine`); `null`
   * for a line placed before the record existed (treated as returnable) or one
   * the order no longer lists. A complaint line recorded `false` starts with an
   * approved refund of 0 and is marked in the admin case view. Optional on the
   * wire, so an older producer still parses.
   */
  returnableAtPurchase: z.boolean().nullable().optional(),
  /** 180 FR-B12 — the serial number the customer gave, on a complaint line. */
  serialNumber: z.string().nullable(),
  /**
   * Issue #2787 — on a settled return line that withheld an amount: whether it
   * was a fee or damages, how much, and why. Absent when nothing was withheld,
   * on an open case, and on a line settled before 0.117.0, whose withheld
   * amount is a fee. Optional on the wire, so an older producer still parses.
   * The buyer reads it too (issue #3284), without the reason of a refused
   * parcel: the buyer's page says one fixed sentence for it.
   */
  deduction: returnCaseItemDeductionSchema.optional(),
  /**
   * Issue #905 — on a return line whose refund an earlier complaint lowered: by how much, and the
   * complaints of the order line settled with money before (`ReturnCaseSummary.reference`). The
   * buyer's view only.
   */
  earlierComplaints: z.object({ amount: z.number().finite().positive(), references: z.array(z.string()).min(1) }).optional(),
});
export type ReturnCaseItemDto = z.infer<typeof returnCaseItemSchema>;

export const returnCaseCommentSchema = z.object({
  id: uuidSchema,
  /** `guest` — posted through a guest's tracking link (`specs/181-guest-complaints/` FR-042). */
  authorKind: z.enum(['admin', 'customer', 'guest']),
  body: z.string(),
  isCustomerVisible: z.boolean(),
  /**
   * `specs/180-off-platform-complaints/` FR-A20: the operator asked for the
   * comment to be e-mailed. Admin view only — the buyer's view leaves it out —
   * and it says "requested", not "sent": delivery is asynchronous (FR-A50).
   */
  notifyCustomer: z.boolean().optional(),
  createdAt: isoDateTimeSchema,
});
export type ReturnCaseCommentDto = z.infer<typeof returnCaseCommentSchema>;

export const returnCaseSummarySchema = z.object({
  id: uuidSchema,
  rmaNumber: z.string().nullable(),
  kind: returnKindSchema,
  /** `null` = a case without a platform order (180 R5, FR-B34). */
  orderId: uuidSchema.nullable(),
  statusCode: returnStatusCodeSchema,
  statusLabel: z.string(),
  /** What the settlement refunded or credited. 0 until `resolutionType` is set, and then not an amount to show. */
  totalRefundAmount: z.number().finite(),
  /** Issue #3800 — how the case was settled; `null` until it is. Optional on the wire, so an older producer still parses. */
  resolutionType: resolutionTypeSchema.nullable().optional(),
  /**
   * Issue #3800 — on an open case that is not settled: what its lines, and the order's delivery and surcharge,
   * are expected to refund. Absent when that is nothing. The settlement decides the amount.
   */
  expectedRefundAmount: z.number().finite().positive().optional(),
  /**
   * Issues #905 and #3889 — on an open case that is not settled: the shop has received nothing for the
   * order, so there is nothing to refund, and `expectedRefundAmount` is absent. Gone when money arrives.
   */
  nothingOwed: z.literal(true).optional(),
  /**
   * Issue #905 — on a settled case, when part or all of `totalRefundAmount` was not given back but
   * lowered what the customer has to pay for the order (`amount_due`) or their debt on a credit
   * limit (`debt`). `givenBack` is the rest: paid out, or a credit; `0` when nothing was.
   */
  refundLowered: z
    .object({
      amount: z.number().finite().positive(),
      what: z.enum(['amount_due', 'debt']),
      givenBack: z.number().finite().nonnegative(),
    })
    .optional(),
  currency: z.string().length(3),
  submittedAt: isoDateTimeSchema,
  /**
   * Who filed the case (`specs/170-organization-roles/` FR-053, research R-41
   * item 6). A buyer whose role holds `returns.view_organization` lists the
   * Organization's cases, so the summary names its filer — as the order summary
   * carries `placedByCustomerAccountId` — and the storefront can tell a
   * colleague's case, whose follow-up actions stay the filer's, from the
   * caller's own. Additive: the detail always carried it, and the operator's
   * row (`adminReturnRowSchema`) inherits it through `.extend`.
   *
   * `null` = a **guest case** (`specs/181-guest-complaints/` research R-2): filed by
   * a person without an account, with no organization either. Admin consumers
   * must handle it.
   */
  customerAccountId: uuidSchema.nullable(),
  /**
   * `specs/180-off-platform-complaints/` FR-A44 (D-4, research R-20): the case's
   * readable reference — its RMA number once assigned, until then `#` plus the
   * first eight hex characters of its id, upper-cased. Computed on read, never
   * stored; a display aid, not a key (the link carries the id).
   */
  reference: z.string(),
  /** 180 FR-B34 — derived: the case has no platform order. Never written. */
  offPlatform: z.boolean(),
  /** 180 D-3 — the first line's product name; the reader composes "+N more" from `lineCount`. */
  productLabel: z.string(),
  lineCount: z.number().int().nonnegative(),
  /** 180 D-3 — the purchase date of a case without an order; `null` on order cases. */
  purchaseDate: calendarDateSchema.nullable(),
  /** 181 — derived: the case has no customer account (a guest filed it). Never written. */
  guest: z.boolean(),
});
export type ReturnCaseSummary = z.infer<typeof returnCaseSummarySchema>;

/** 180 FR-B16 — the ship-back address as submitted. */
export const returnAddressSnapshotSchema = z.object({
  name: z.string().trim().min(1).max(200),
  company: z.string().trim().max(200).optional(),
  street: z.string().trim().min(1).max(255),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(120),
  countryCode: z.string().regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2'),
  phone: z.string().trim().max(40).optional(),
});
export type ReturnAddressSnapshot = z.infer<typeof returnAddressSnapshotSchema>;

/**
 * Issue #3896 — the values of `returns.return_shipping_cost_bearer`: who pays for sending the goods
 * back, as the shop tells its customers. `unstated` tells them nothing.
 */
export const RETURN_SHIPPING_COST_SETTINGS = ['unstated', 'customer', 'shop'] as const;
export const returnShippingCostSettingSchema = z.enum(RETURN_SHIPPING_COST_SETTINGS);
export type ReturnShippingCostSetting = z.infer<typeof returnShippingCostSettingSchema>;

/**
 * Issues #3777 and #3896 — how the goods travel back, as the customer's case page says it: the
 * shop's return address, read when the page is (`returns.return_address`), and who pays for sending
 * them, as stated when the case was filed. Each key is left out when there is nothing to say.
 */
export const returnShippingSchema = z.object({
  address: returnAddressSnapshotSchema.optional(),
  costBearer: returnCostBearerSchema.optional(),
});
export type ReturnShipping = z.infer<typeof returnShippingSchema>;

/** 180 FR-B16 — the contact data as submitted. */
export const returnContactSchema = z.object({
  name: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
});
export type ReturnContact = z.infer<typeof returnContactSchema>;

export const returnClauseModeSchema = z.enum(['must_accept', 'inform_only']);
export type ReturnClauseMode = z.infer<typeof returnClauseModeSchema>;

/**
 * 180 FR-B31 — a clause as the submission showed it, stored with the case: every
 * clause shown (both modes), in the submission language, with the link as shown.
 */
export const shownClauseSchema = z.object({
  clauseId: uuidSchema,
  revision: z.number().int(),
  mode: returnClauseModeSchema,
  language: z.string(),
  label: z.string(),
  text: z.string(),
  linkUrl: z.string().url().nullable(),
});
export type ShownClause = z.infer<typeof shownClauseSchema>;

/** 180 FR-B20 — what an attachment is. */
export const returnAttachmentTypeSchema = z.enum(['photo', 'proof_of_purchase', 'other']);
export type ReturnAttachmentType = z.infer<typeof returnAttachmentTypeSchema>;

/**
 * An attachment of a case (180 FR-B20, FR-B23; research R-12). Its bytes are served by
 * the case's own guarded file routes; it is never a media-library asset.
 */
export const returnAttachmentSchema = z.object({
  id: uuidSchema,
  returnCaseId: uuidSchema,
  /** The line the file shows (a photo of that product's defect); `null` for the whole case. */
  returnCaseItemId: uuidSchema.nullable(),
  type: returnAttachmentTypeSchema,
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  /** 181 (admin-api.md A2) — a guest added the file, before filing or through the tracking link. */
  uploadedByGuest: z.boolean(),
});
export type ReturnAttachmentDto = z.infer<typeof returnAttachmentSchema>;

/** `POST /api/v1/returns/uploads` — a pending upload, claimed by the create request (180 §C2). */
export const returnUploadSchema = z.object({
  uploadId: uuidSchema,
  type: returnAttachmentTypeSchema,
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  expiresAt: isoDateTimeSchema,
});
export type ReturnUploadDto = z.infer<typeof returnUploadSchema>;

/** The non-file fields of a multipart upload (180 §C2, §C4). */
export const returnAttachmentUploadFieldsSchema = z.object({
  type: returnAttachmentTypeSchema,
  returnCaseItemId: uuidSchema.optional(),
});

/** The limits an upload is judged by (180 FR-B20). */
export const RETURN_ATTACHMENT_LIMITS = {
  maxFileBytes: 10 * 1024 * 1024,
  maxSubmissionBytes: 30 * 1024 * 1024,
  maxFilesPerCase: 10,
  acceptedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
} as const;

/**
 * Who authorized a case (`specs/180-off-platform-complaints/` FR-A40 – FR-A43).
 * `adminUserId` null: authorized before the authorizer was recorded and the
 * audit log names nobody (*unknown*). `name` null with an id: the id resolves to
 * no administrator any more (*former administrator*). The name is resolved at
 * read, never stored.
 */
export const returnCaseAuthorizerSchema = z.object({
  adminUserId: uuidSchema.nullable(),
  name: z.string().nullable(),
});
export type ReturnCaseAuthorizer = z.infer<typeof returnCaseAuthorizerSchema>;

/**
 * What became of the corrective invoice for a settled case (D-92, issue #156).
 *
 * `correctiveInvoiceId: null` alone is a two-way answer to a question with more
 * answers: it stands for "no correction was due", "none was asked for" and "one
 * was asked for and we do not know" at once. `not_due` is final and carries its
 * own reason — `order_not_invoiced`: a return settled before the order was
 * invoiced, whose goods drop off that invoice instead (issue #435).
 *
 * Issue #2754 — a complaint settled with money before the order's first VAT
 * invoice is a price reduction granted after delivery: the invoice is issued at
 * full value and a correction follows it straight away. Until then the refund
 * is `awaiting_invoice`; once that invoice is issued it is `issued`, or
 * `failed` when the correction could not be made — the invoice stands, and an
 * operator issues the correction from the case. A complaint's `not_due` was
 * written by 0.115.0 for the same complaint and is read as `awaiting_invoice`;
 * a return's `not_due` is final.
 *
 * `issued` is exactly the case where the settlement holds an invoice id.
 *
 * Issue #3412 — `replaced`: another document stands in for the correction, and
 * the operator entered its number and date. Final: no correction follows it.
 */
export const correctiveInvoiceOutcomeSchema = z.enum(['issued', 'not_due', 'not_requested', 'awaiting_invoice', 'failed', 'replaced']);
export type CorrectiveInvoiceOutcome = z.infer<typeof correctiveInvoiceOutcomeSchema>;

/**
 * Issue #3412 — the document that replaces a case's corrective invoice, issued
 * outside this case: its number, and the day it was issued.
 */
export const correctionReplacementSchema = z
  .object({ number: z.string().trim().min(1).max(128), date: calendarDateSchema })
  .strict();
export type CorrectionReplacement = z.infer<typeof correctionReplacementSchema>;

/**
 * The persisted corrective-invoice answer, as the case detail reports it.
 *
 * The settlement *response* (`settlementResultSchema` below) says the same
 * thing with the document's number attached, and only at the moment of
 * settling. This is the copy a reloaded screen reads, so it names what the
 * `Refund` row holds and nothing else: resolving the number would mean reading
 * `invoices` from `returns` on a screen that must keep answering while that
 * module is off.
 */
export const returnCaseCorrectiveInvoiceSchema = z.object({
  outcome: correctiveInvoiceOutcomeSchema,
  /** The correction, when one was issued. Null in the other outcomes. */
  invoiceId: uuidSchema.nullable(),
  /** Issue #3412 — the document that stands in for the correction, when `replaced`. The operator's view only. */
  replacedBy: correctionReplacementSchema.optional(),
});
export type ReturnCaseCorrectiveInvoice = z.infer<typeof returnCaseCorrectiveInvoiceSchema>;

/**
 * Issue #3395 — how a return of an order still owed on a credit limit is
 * settled: `lowered` comes off the debt, and only `rest`, what the customer has
 * paid of the return's value, is paid out by a refund or raises the limit as a
 * credit.
 */
export const returnCreditDebtSchema = z.object({
  lowered: z.number().finite().nonnegative(),
  rest: z.number().finite().nonnegative(),
  /** On a case settled as a credit: the organization has no limit to raise by `rest`, so the shop settles it by hand. */
  restOutstanding: z.literal(true).optional(),
});
export type ReturnCreditDebt = z.infer<typeof returnCreditDebtSchema>;

/**
 * Issue #905 — a settled case whose money a person at the shop sends: a bank
 * transfer, or anything no payment gateway sent. `amount` is what goes out,
 * without what only lowered a debt. `paidOutAt`: when an operator confirmed
 * that they sent it, `null` until then; `by` names them.
 */
export const returnRefundPayoutSchema = z.object({
  amount: z.number().finite().positive(),
  paidOutAt: isoDateTimeSchema.nullable(),
  by: z.string().nullable(),
});
export type ReturnRefundPayout = z.infer<typeof returnRefundPayoutSchema>;

/** `PUT /admin/returns/:id/refund-payout`: `true` confirms the payout, `false` takes the confirmation back. */
export const refundPayoutRequestSchema = z.object({ paidOut: z.boolean() }).strict();
export type RefundPayoutRequest = z.infer<typeof refundPayoutRequestSchema>;

/**
 * Issue #905 — where a consumer's withdrawal stands against the 14 days to
 * reimburse it (Directive 2011/83 art. 13):
 *
 * - `awaiting_goods`: neither the goods nor the proof of sending arrived, so the
 *   refund may be withheld;
 * - `on_track`, `due_soon` (three days or fewer are left), `overdue`;
 * - `payout_pending`: settled, and a person has not confirmed sending the money;
 * - `settlement_unfinished`: a settlement was started and not finished, so the
 *   money may have moved;
 * - `reimbursed`.
 */
export const reimbursementStateSchema = z.enum([
  'awaiting_goods',
  'on_track',
  'due_soon',
  'overdue',
  'payout_pending',
  'settlement_unfinished',
  'reimbursed',
]);
export type ReimbursementState = z.infer<typeof reimbursementStateSchema>;

/** The deadline as the list shows it. */
export const returnReimbursementSchema = z.object({
  state: reimbursementStateSchema,
  dueAt: isoDateTimeSchema,
  /** The due date passed before the case was reimbursed. */
  pastDue: z.boolean(),
  /**
   * Issue #3887 — on a withdrawal settled with nothing paid out (#3757): a payment received later took
   * more than was left to pay, and this much of the difference is still owed to the consumer. `dueAt`
   * is then counted from the day that payment was received, and the case is listed until the return
   * of the difference is recorded on the order (#3765). Absent: no difference is owed.
   */
  differenceOwed: z.number().finite().positive().optional(),
});
export type ReturnReimbursement = z.infer<typeof returnReimbursementSchema>;

/** The deadline as the case shows it. `state` is `null` when the case ended without a refund or is outside the deadline. */
export const returnReimbursementDetailSchema = returnReimbursementSchema.extend({
  state: reimbursementStateSchema.nullable(),
  /** Issue #3887 — with `differenceOwed`: when the payment that left it owed was received, the day `dueAt` counts from. */
  differencePaidAt: isoDateTimeSchema.optional(),
  /**
   * When the shop received the withdrawal; `receivedNote` says how that is known, when an operator set it.
   * `null` on a case an operator marked whose day was lost: an erasure before issue #3778 took it.
   */
  receivedAt: isoDateTimeSchema.nullable(),
  receivedNote: z.string().nullable(),
  /**
   * No goods come back, so the deadline does not wait for them: nothing of the order had been
   * started when the withdrawal was received, or an operator said so; and nothing came back since.
   */
  goodsNotExpected: z.boolean(),
  /**
   * What an operator said about it last, or `null` while nobody has: that no goods come back, with
   * the reason, or that they do. `by` is `null` for an administrator who no longer exists; `reason`
   * is empty once the customer's personal data was erased.
   */
  goodsStatement: z
    .object({ at: isoDateTimeSchema, notExpected: z.boolean(), reason: z.string(), by: z.string().nullable() })
    .nullable(),
  /**
   * The shop has received no money for the order, so `state` is `null` and no deadline runs. Money
   * that arrives later brings it back, with the same `dueAt`.
   */
  nothingOwed: z.literal(true).optional(),
  /** An operator took the case out of the deadline. `by` is `null` for an administrator who no longer exists. */
  // `reason` is empty once the customer's personal data was erased.
  excluded: z.object({ at: isoDateTimeSchema, reason: z.string(), by: z.string().nullable() }).nullable(),
});
export type ReturnReimbursementDetail = z.infer<typeof returnReimbursementDetailSchema>;

/**
 * `PUT /admin/returns/:id/withdrawal-received-at`: the shop received the
 * withdrawal before the case was filed. Never later than the filing.
 */
export const withdrawalReceivedAtRequestSchema = z
  .object({ receivedAt: isoDateTimeSchema, note: z.string().trim().min(1).max(2000) })
  .strict();
export type WithdrawalReceivedAtRequest = z.infer<typeof withdrawalReceivedAtRequestSchema>;

/** `PUT /admin/returns/:id/reimbursement-exclusion`: a reason takes the case out of the deadline, `null` puts it back. */
export const reimbursementExclusionRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(2000).nullable() })
  .strict();
export type ReimbursementExclusionRequest = z.infer<typeof reimbursementExclusionRequestSchema>;

/** `PUT /admin/returns/:id/goods-not-expected`: a reason says that no goods come back, `null` that they do. */
export const goodsNotExpectedRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(2000).nullable() })
  .strict();
export type GoodsNotExpectedRequest = z.infer<typeof goodsNotExpectedRequestSchema>;

/**
 * Issue #3722 — `PUT /admin/returns/:id/consumer-withdrawal-mark`: the return is a consumer's
 * withdrawal whose statement reached the shop outside the storefront, on the day `receivedOn` in
 * the shop's time zone. Sent again, it corrects the reason and the day; `DELETE` undoes it.
 */
export const markConsumerWithdrawalRequestSchema = z
  .object({ receivedOn: calendarDateSchema, reason: z.string().trim().min(1).max(2000) })
  .strict();
export type MarkConsumerWithdrawalRequest = z.infer<typeof markConsumerWithdrawalRequestSchema>;

/** The mark as the case shows it. The reason is `null` once the customer's personal data was erased; the day stays (issue #3778). */
export const consumerWithdrawalMarkSchema = z.object({
  receivedOn: calendarDateSchema.nullable(),
  reason: z.string().nullable(),
  markedAt: isoDateTimeSchema,
  /** `null` for an administrator who no longer exists. */
  by: z.string().nullable(),
});
export type ConsumerWithdrawalMark = z.infer<typeof consumerWithdrawalMarkSchema>;

export const withdrawalScopeSchema = z.enum(['whole_order', 'lines']);
export type WithdrawalScope = z.infer<typeof withdrawalScopeSchema>;

/** Which door a withdrawal came through. `withdrawal_function_public` is reserved: nothing writes it. */
export const withdrawalChannelSchema = z.enum(['withdrawal_function', 'withdrawal_function_public', 'returns_form']);
export type WithdrawalChannel = z.infer<typeof withdrawalChannelSchema>;

/**
 * Why one try of a withdrawal's acknowledgement did not send it (issue #905): the sender's answer,
 * `no_recipient` when there was no address, `gone` when the case or its statement could not be read.
 */
export const withdrawalAcknowledgementFailureSchema = z.enum([
  'failed',
  'no_transport',
  'deactivated',
  'logged',
  'no_definition',
  'invalid_recipient',
  'no_recipient',
  'gone',
]);
export type WithdrawalAcknowledgementFailure = z.infer<typeof withdrawalAcknowledgementFailureSchema>;

/**
 * Issue #905 — how the acknowledgement of a statement went, as far as
 * the platform knows: how many passes of the retry failed, when it was last tried, by the retry or
 * an operator, and why it did not go out then. `hasAddress` is whether there is an address to send
 * it to; `addressErased`, that the customer's personal data took it away. The operator's view only.
 */
export const withdrawalAcknowledgementDeliverySchema = z.object({
  attempts: z.number().int().nonnegative(),
  lastAttemptAt: isoDateTimeSchema.nullable(),
  lastFailure: withdrawalAcknowledgementFailureSchema.nullable(),
  hasAddress: z.boolean(),
  addressErased: z.boolean(),
});
export type WithdrawalAcknowledgementDelivery = z.infer<typeof withdrawalAcknowledgementDeliverySchema>;

/**
 * A consumer's withdrawal statement as received (issue #905, design §4.1): the shop's evidence,
 * unchanged by anything that happens to the case. `consumerName` and `confirmationEmail` are
 * `null` once the customer's personal data is erased; the e-mail address is also `null` for a
 * colleague who sees the Organization's cases.
 */
export const withdrawalStatementSchema = z.object({
  id: uuidSchema,
  returnCaseId: uuidSchema,
  orderId: uuidSchema,
  channel: withdrawalChannelSchema,
  submittedAt: isoDateTimeSchema,
  consumerName: z.string().nullable(),
  confirmationEmail: z.string().nullable(),
  orderNumber: z.string(),
  scope: withdrawalScopeSchema,
  lines: z.array(z.object({ orderItemId: uuidSchema, productName: z.string(), quantity: z.number().int().positive() })),
  /** What a withdrawal from the whole order did not include, because it cannot be returned. */
  notIncludedLines: z.array(
    z.object({ orderItemId: uuidSchema, productName: z.string(), quantity: z.number().int().positive() }),
  ),
  /** `false` = sent in the days of grace after the statutory period, for the operator to judge. */
  withinStatutoryPeriod: z.boolean(),
  periodEndsAt: isoDateTimeSchema.nullable(),
  /** When the acknowledgement e-mail was sent; `null` = not sent yet. */
  acknowledgementSentAt: isoDateTimeSchema.nullable(),
  /** Issue #905 — how the acknowledgement went. The operator's view only. */
  acknowledgementDelivery: withdrawalAcknowledgementDeliverySchema.optional(),
});
export type WithdrawalStatement = z.infer<typeof withdrawalStatementSchema>;

/**
 * `POST /api/v1/admin/returns/:id/withdrawal-acknowledgement/send` (issue
 * #905) — the operator's *Send the confirmation again*: whether it went out now, and why not.
 * One already sent answers `sent: true` and is not sent again.
 */
export const withdrawalAcknowledgementSendResultSchema = z.object({
  sent: z.boolean(),
  reason: withdrawalAcknowledgementFailureSchema.nullable(),
});
export type WithdrawalAcknowledgementSendResult = z.infer<typeof withdrawalAcknowledgementSendResultSchema>;

/**
 * `GET /api/v1/admin/returns/:id/withdrawal-acknowledgement/text` (issue #905) — the acknowledgement
 * as plain text, for the shop to send or print itself when the e-mail cannot go out: the wording the
 * e-mail comes with, in the statement's language (`en-US` for any language it has no wording in),
 * with the statement's content and the date and time it was received.
 */
export const withdrawalAcknowledgementTextSchema = z.object({
  language: z.string(),
  subject: z.string(),
  text: z.string(),
});
export type WithdrawalAcknowledgementText = z.infer<typeof withdrawalAcknowledgementTextSchema>;

export const returnCaseDetailSchema = returnCaseSummarySchema.extend({
  salesChannelId: uuidSchema,
  /** `null` = a guest case (181). */
  customerAccountId: uuidSchema.nullable(),
  organizationId: uuidSchema.nullable(),
  returnDeliveryMethodId: uuidSchema.nullable(),
  appliedReturnCost: z.number().finite(),
  returnCostBearer: returnCostBearerSchema,
  freeReturnEligible: z.boolean(),
  resolutionType: resolutionTypeSchema.nullable(),
  rejectionReason: z.string().nullable(),
  items: z.array(returnCaseItemSchema),
  comments: z.array(returnCaseCommentSchema),
  /**
   * Null while the case has no `Refund` row — never settled, or settled as a
   * replacement or repair, which corrects no document and is not an outcome of
   * "not requested" (D-92).
   */
  correctiveInvoice: returnCaseCorrectiveInvoiceSchema.nullable(),
  /** Issue #905 — set when a person sends the case's money. The operator's view only. */
  refundPayout: returnRefundPayoutSchema.optional(),
  /** Issue #905 — the deadline to reimburse a consumer's withdrawal. The operator's view only. */
  reimbursement: returnReimbursementDetailSchema.optional(),
  /** Issue #905 — an open consumer's withdrawal from goods that never left the shop: nothing is to be sent back. */
  nothingToSendBack: z.literal(true).optional(),
  /**
   * Issues #3777 and #3896 — where to send the goods back and who pays for it. The buyer's view only,
   * and only while the case is open and not settled; absent when there is nothing to say.
   */
  returnShipping: returnShippingSchema.optional(),
  /**
   * Issue #3824 — an authorized consumer's withdrawal no goods are expected for: the settlement takes
   * it to `resolved` without `received`. The operator's view only.
   */
  settlesWithoutGoods: z.literal(true).optional(),
  /**
   * The settled case left its order open with nothing on it to deliver: every unit is given back,
   * no goods are known to have been sent, and only cancelling the order releases what it reserves.
   * The operator's view only.
   */
  orderToCancel: z.literal(true).optional(),
  /**
   * Issue #3395 — on a case settled with money, when it lowered a debt on a credit limit, or when a
   * credit raised no limit because the organization has none (`restOutstanding`, `lowered` may be 0).
   */
  creditDebt: returnCreditDebtSchema.optional(),
  /**
   * Issue #3757 — on a case settled as a refund while no payment was recorded for the order: nothing
   * was paid out, and what the customer has to pay for the order is lower by this much.
   */
  amountDueLowered: z.number().finite().nonnegative().optional(),
  /**
   * Issue #3757 — with `amountDueLowered`: the customer paid more than was left to pay all the same,
   * and a difference is owed to them. The order says how much, and is where it is dealt with
   * (`OrderAmountDue.overpaid`). The operator's view only.
   */
  owedAfterPayment: z.literal(true).optional(),
  /**
   * Issue #876 — the order's delivery cost and payment surcharge this case
   * refunds: a consumer's withdrawal from the whole sale refunds both
   * (Directive 2011/83 art. 13(1)) on the case that completes it. The approved
   * amounts — provisional until the case is settled — and `0` on every other
   * case. Optional on the wire, so an older producer still parses.
   */
  chargeRefunds: z.object({ delivery: z.number().finite(), surcharge: z.number().finite() }).optional(),
  /**
   * Whether the case is a consumer's withdrawal from a distance contract (issue
   * #905, design §2): a `return` by a personal Organization, filed while the
   * withdrawal function was available for the order, or a `return` an operator
   * marked as one (`withdrawalMark`). `null` for a case filed before the
   * classification existed.
   */
  consumerWithdrawal: z.boolean().nullable(),
  /** Issue #3722 — set when an operator marked the return as a consumer's withdrawal. The operator's view only. */
  withdrawalMark: consumerWithdrawalMarkSchema.optional(),
  /** Issue #905 — the IANA zone the shop counts this case's periods in, to show its dates in. Admin view only. */
  timeZone: z.string().optional(),
  /**
   * Issue #2787 — the operator marked the case *Parcel refused — never
   * delivered*: a return whose goods never reached the buyer. Settable until
   * the case is settled. Before the order's first VAT invoice those goods stay
   * off it and no correction follows; once an invoice covers them, the
   * correction says the parcel was refused. Optional on the wire, so an older
   * producer still parses; absent reads as `false`. The buyer's view carries it
   * only when something was withheld for it (issue #3284).
   */
  deliveryRefused: z.boolean().optional(),
  /**
   * Issue #2787 — the debit note the case's damages are documented by: issued
   * (with its id and number), failed, or not issued because `invoices` was off
   * (`unavailable`). Absent on a case that withheld no damages. The number is
   * the one the case recorded, so the screen answers while `invoices` is off.
   * The buyer's view has an issued one only (issue #3284).
   */
  debitNote: z
    .object({ outcome: debitNoteOutcomeSchema, id: uuidSchema.nullable(), number: z.string().nullable() })
    .optional(),
  /**
   * Issue #905 — the withdrawal statement the case was filed with; `null` on every other case.
   * Optional on the wire, so an older producer still parses.
   */
  withdrawalStatement: withdrawalStatementSchema.nullable().optional(),
  /**
   * Issue #905 — the account a consumer's refund goes to, masked, and their consent; `null` when
   * neither was given, and to a colleague of the consumer. Optional on the wire, as above.
   */
  refundAccount: refundAccountViewSchema.nullable().optional(),
  /**
   * Issue #905 — the operator's view: whether `PUT /api/v1/admin/returns/:id/refund-account` takes a
   * number now, which it does only while a refund is owed or can still be owed. Absent in the buyer's view.
   */
  refundAccountWritable: z.boolean().optional(),
  /**
   * Issue #905 — the buyer's view: whether `POST /api/v1/returns/:id/cancel` takes the case from the
   * reader now. The route's own rule read back — the filer only, not in a support session on a
   * withdrawal statement, no settlement under way, and an edge to `cancelled` in the status graph —
   * so the storefront offers *Cancel* on this value alone. Absent in the operator's view; absent
   * reads as `false`.
   */
  customerCancellable: z.boolean().optional(),
  /**
   * Issue #905 — on a consumer withdrawal in the operator's view: the tax ID the billing data of the
   * order held when it was placed, `null` when there was none or nothing recorded it. A personal
   * account may withdraw either way; the operator sees that the purchase may have been a business one.
   */
  buyerTaxId: z.string().nullable().optional(),
  /** The consumer's consent to a resolution other than a refund, when one is on record (design D1). */
  alternativeResolutionConsent: alternativeResolutionConsentSchema.nullable(),
  /** When the case entered `authorized`; null while it has not. */
  authorizedAt: isoDateTimeSchema.nullable(),
  /**
   * `specs/180-off-platform-complaints/` FR-A41: who authorized it. Null while the
   * case is not authorized — and on the buyer's view, which names no operator.
   */
  authorizedBy: returnCaseAuthorizerSchema.nullable(),
  /**
   * Issue #3791 — who filed the case and for which organization, within the reader's reach. `null`
   * for a guest, an erased account and one the reader may not see. The operator's view only.
   */
  customer: z.object({ id: uuidSchema, name: z.string() }).nullable().optional(),
  /** `hasPage`: whether the admin still has a page for it; a deleted organization has none. */
  organization: z.object({ id: uuidSchema, name: z.string(), hasPage: z.boolean() }).nullable().optional(),
  // --- 180 phase B (contracts/admin-api.md §B2) ---
  /** The purchase as the customer stated it; `null` on order cases. */
  purchase: z.object({ proofNumber: z.string().nullable(), date: calendarDateSchema }).nullable(),
  /** `null` on order cases and after erasure (FR-B43). */
  contact: returnContactSchema.nullable(),
  returnAddress: returnAddressSnapshotSchema.nullable(),
  attachments: z.array(returnAttachmentSchema),
  acceptedClauses: z.array(shownClauseSchema),
  clausesAcceptedAt: isoDateTimeSchema.nullable(),
  /** The note of a `settled_outside` settlement — admin view only (`null` on the buyer's). */
  resolutionNote: z.string().nullable(),
  /** When the filer's personal data was erased (D-8) — admin view only. */
  personalDataErasedAt: isoDateTimeSchema.nullable(),
  // --- 181 guest complaints (contracts/admin-api.md A2); `null` on customer cases ---
  /** When the guest's contact address was verified (FR-063). */
  contactVerifiedAt: isoDateTimeSchema.nullable(),
  /** Computed: `closedAt` + 90 days. `null` while the case is open, or once erased. */
  trackingLinkValidUntil: isoDateTimeSchema.nullable(),
  /** Computed: `closedAt` + the clamped retention. `null` while open or once erased. */
  guestDataErasureDueAt: isoDateTimeSchema.nullable(),
});
export type ReturnCaseDetail = z.infer<typeof returnCaseDetailSchema>;

// ---------------------------------------------------------------------------
// Customer requests (US1)
// ---------------------------------------------------------------------------

/** Why an order's withdrawal function is not available to the account that placed it (issue #905). */
export const withdrawalUnavailableReasonSchema = z.enum([
  /** The Organization was a company when the order was placed. */
  'not_consumer',
  'period_ended',
  'order_cancelled',
  /** Every unit that may be returned is in a live case already, or no line may be returned. */
  'nothing_to_withdraw',
]);
export type WithdrawalUnavailableReason = z.infer<typeof withdrawalUnavailableReasonSchema>;

export const returnableLineSchema = z.object({
  orderItemId: uuidSchema,
  productId: uuidSchema,
  name: z.string(),
  purchasedQty: z.number().int().positive(),
  remainingReturnableQty: z.number().int().nonnegative(),
  paidUnitAmount: z.number().finite(),
  currency: z.string().length(3),
  /**
   * Feature 155 — may this line be included in a `return` case? (complaints are never
   * restricted). From the value recorded at placement; a line placed before the feature
   * is returnable (FR-025).
   */
  returnable: z.boolean(),
  notReturnableReason: z.enum(['product_not_returnable']).optional(),
});

export const returnableResponseSchema = z.object({
  /**
   * `false` = no `return`-kind case can be opened. With `reason: 'no_returnable_lines'`
   * (feature 155) a `complaint` is still accepted.
   */
  eligible: z.boolean(),
  reason: z
    .enum(['order_not_completing', 'window_passed', 'fully_returned', 'no_returnable_lines'])
    .optional(),
  freeReturnEligible: z.boolean(),
  lines: z.array(returnableLineSchema),
});
export type ReturnableResponse = z.infer<typeof returnableResponseSchema>;

/**
 * What the withdrawal form asks about the refund (issue #905): `none` — the payment is returned the
 * way it came; `account` — it was a bank transfer, so the number is useful and no consent is
 * needed; `account_and_consent` — it cannot be returned that way, or nothing says that it can.
 * Every field stays optional: none of them may hold a withdrawal back.
 */
export const refundDetailsAskedSchema = z.enum(['none', 'account', 'account_and_consent']);
export type RefundDetailsAsked = z.infer<typeof refundDetailsAskedSchema>;

/** A withdrawal the consumer already sent for the order, as the page of the order names it (issue #905). */
export const sentWithdrawalSchema = z.object({
  returnCaseId: uuidSchema,
  reference: z.string(),
  /** In the language of the request. */
  statusLabel: z.string(),
  submittedAt: isoDateTimeSchema,
});
export type SentWithdrawal = z.infer<typeof sentWithdrawalSchema>;

/**
 * `GET /api/v1/orders/:orderId/withdrawal` (issue #905, design §5.2) — whether the account that
 * placed the order may withdraw from the contract now (Directive 2011/83 art. 11a). Anyone else
 * is answered `404`, as for an order that does not exist.
 */
export const withdrawalAvailabilitySchema = z.object({
  available: z.boolean(),
  /** Present exactly when `available` is `false`. */
  reason: withdrawalUnavailableReasonSchema.optional(),
  /** The start of the period; `null` = the order has not been completed and the period has not started. */
  periodStartsAt: isoDateTimeSchema.nullable(),
  /** The end of the statutory 14 days; `null` while they have not started. */
  periodEndsAt: isoDateTimeSchema.nullable(),
  /** The end of the shop's own longer return period; `null` while it has not started, or when it is no longer than the statutory one. */
  shopPeriodEndsAt: isoDateTimeSchema.nullable(),
  /** The last instant a withdrawal is accepted: the longer free-return window and the grace included. */
  availableUntil: isoDateTimeSchema.nullable(),
  /** The IANA zone the period is counted in: the dates above, and the receipt, are shown in it. */
  timeZone: z.string(),
  /** What the form starts with, from the account and the order. */
  prefill: z.object({ consumerName: z.string(), confirmationEmail: z.string(), orderNumber: z.string() }),
  refundDetails: refundDetailsAskedSchema,
  /**
   * Issue #905 — `true` when no payment is recorded for the order, so a withdrawal owes nothing yet:
   * the form then does not say that money comes back. The account number stays optional and can
   * still be given, for a transfer may be on its way. Absent otherwise.
   */
  nothingPaid: z.boolean().optional(),
  /**
   * Issue #3896 — who pays for sending the goods back, as `returns.return_shipping_cost_bearer` of the
   * order's channel says it now. Absent while the shop states nothing.
   */
  returnCostBearer: returnCostBearerSchema.optional(),
  /** Every line of the order; one with `returnable: false` or nothing left cannot be withdrawn. */
  lines: z.array(
    returnableLineSchema.extend({
      /** Units in a complaint that is not settled yet: the shop has to be asked about them. */
      underComplaintQty: z.number().int().positive().optional(),
      /** Units whose whole price a complaint already gave back. */
      refundedQty: z.number().int().positive().optional(),
    }),
  ),
  /** What the account already withdrew from, the newest first; a cancelled one too. */
  sent: z.array(sentWithdrawalSchema).optional(),
});
export type WithdrawalAvailability = z.infer<typeof withdrawalAvailabilitySchema>;

/** The refusal of a no-order line naming both or neither a product and a model (180 FR-B12). */
export const PRODUCT_OR_MODEL_REQUIRED = 'product_or_model_required';

const clauseReferenceSchema = z.object({ id: uuidSchema, revision: z.number().int().positive() });

/**
 * Pending uploads of the caller, claimed in the case's transaction (research R-12).
 * `line` ties a file to one line of this request — its index in `lines` — so a photo
 * shows the defect of that product; without it the file belongs to the whole case. The
 * index stays below the request's own line bound (issue #943).
 */
const caseAttachmentsSchema = (linesMax: number) =>
  z
    .array(z.object({ uploadId: uuidSchema, line: z.number().int().min(0).max(linesMax - 1).optional() }))
    .max(RETURN_ATTACHMENT_LIMITS.maxFilesPerCase)
    .optional();

/** What both branches of the create request may carry (180 §C3). */
const createReturnCaseCommon = {
  attachments: caseAttachmentsSchema(REQUEST_LINE_ITEMS_MAX),
  /** Every clause the form rendered (research R-14). */
  shownClauses: z.array(clauseReferenceSchema).optional(),
  /** The `must_accept` clauses ticked. */
  acceptedClauses: z.array(clauseReferenceSchema).optional(),
  comment: z.string().max(2000).optional(),
  /** Idempotency key of the post (research R-18). */
  submissionKey: uuidSchema.optional(),
};

const orderReturnLineSchema = z.strictObject({
  orderItemId: uuidSchema,
  quantity: lineQuantitySchema,
  /**
   * A consumer withdraws without giving a reason (Directive 2011/83 art. 9(1); issue #905), so it
   * may be left out there. A complaint, and a return that is not a withdrawal, still need one:
   * the server refuses them without it as `VALIDATION_FAILED`, `details.code: 'reason_required'`.
   */
  reasonId: uuidSchema.optional(),
  description: z.string().max(2000).optional(),
  serialNumber: z.string().trim().max(100).optional(),
});

const offPlatformReturnLineSchema = z
  .strictObject({
    productId: uuidSchema.optional(),
    modelName: z.string().trim().min(1).max(255).optional(),
    quantity: lineQuantitySchema,
    reasonId: uuidSchema,
    description: z.string().trim().min(1).max(2000),
    serialNumber: z.string().trim().max(100).optional(),
  })
  .refine((l) => Boolean(l.productId) !== Boolean(l.modelName), {
    message: PRODUCT_OR_MODEL_REQUIRED,
    params: { code: PRODUCT_OR_MODEL_REQUIRED },
  });

/** A case against a platform order (unchanged but for the fields of 180 §C3). */
export const createOrderReturnCaseRequestSchema = z.strictObject({
  orderId: uuidSchema,
  kind: returnKindSchema,
  /** As many as the order can hold (issue #943). */
  lines: z.array(orderReturnLineSchema).min(1).max(ORDER_LINE_ITEMS_MAX),
  ...createReturnCaseCommon,
  attachments: caseAttachmentsSchema(ORDER_LINE_ITEMS_MAX),
});

/** A complaint without a platform order (180 FR-B10 – FR-B16). */
export const createOffPlatformComplaintRequestSchema = z.strictObject({
  orderId: z.null(),
  kind: z.literal('complaint'),
  lines: z.array(offPlatformReturnLineSchema).min(1).max(REQUEST_LINE_ITEMS_MAX),
  purchase: z.strictObject({ proofNumber: z.string().trim().max(100).optional(), date: calendarDateSchema }),
  contact: z.strictObject({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(254),
    phone: z.string().trim().max(40).optional(),
  }),
  returnAddress: returnAddressSnapshotSchema,
  ...createReturnCaseCommon,
});

/**
 * `POST /api/v1/returns` (180 §C3). `attachmentAssetIds` is **removed**: no customer
 * could create an asset, and it linked any asset id unchecked (research F5, R-12). It is
 * refused as an unknown key, so a caller still sending it learns it at once.
 */
export const createReturnCaseRequestSchema = z.union([
  createOrderReturnCaseRequestSchema,
  createOffPlatformComplaintRequestSchema,
]);
export type CreateReturnCaseRequest = z.infer<typeof createReturnCaseRequestSchema>;

/**
 * `POST /api/v1/orders/:orderId/withdrawal` (issue #905, design §5.3) — the consumer's confirmed
 * withdrawal statement. A repeated `submissionId` answers the statement already received, `200`
 * instead of `201`: one statement, one case, one acknowledgement. The same id with other content is
 * `422 RETURN_WITHDRAWAL_SUBMISSION_ID_USED`.
 */
export const submitWithdrawalRequestSchema = z
  .strictObject({
    submissionId: uuidSchema,
    consumerName: z.string().trim().min(1).max(200),
    /** Where the acknowledgement of receipt goes. */
    confirmationEmail: z.string().trim().email().max(320),
    scope: withdrawalScopeSchema,
    /** What is withdrawn from, when it is not the whole order: as many lines as it can hold (issue #943). */
    lines: z
      .array(z.strictObject({ orderItemId: uuidSchema, quantity: lineQuantitySchema }))
      .min(1)
      .max(ORDER_LINE_ITEMS_MAX)
      .optional(),
    /** An optional question, never required. */
    reasonId: uuidSchema.optional(),
    comment: z.string().trim().max(2000).optional(),
    /**
     * Where the refund goes when it cannot go back the way it came. A number that is not valid
     * never refuses the withdrawal: it is not kept, and `returnCase.refundAccount` says so.
     */
    refund: z
      .strictObject({
        accountNumber: z.string().max(BANK_ACCOUNT_NUMBER_INPUT_MAX).optional(),
        /** The consent to a refund by transfer; never ticked in advance. */
        transferConsent: z.boolean().optional(),
      })
      .optional(),
    /** The confirmation function's own value: a draft never files anything. */
    confirm: z.literal(true),
  })
  .refine((r) => (r.scope === 'lines') === (r.lines !== undefined), {
    path: ['lines'],
    message: 'lines_match_scope',
    params: { code: 'lines_match_scope' },
  });
export type SubmitWithdrawalRequest = z.infer<typeof submitWithdrawalRequestSchema>;

export const submitWithdrawalResultSchema = z.object({
  statement: withdrawalStatementSchema,
  returnCase: returnCaseDetailSchema,
});
export type SubmitWithdrawalResult = z.infer<typeof submitWithdrawalResultSchema>;
export type CreateOrderReturnCaseRequest = z.infer<typeof createOrderReturnCaseRequestSchema>;
export type CreateOffPlatformComplaintRequest = z.infer<typeof createOffPlatformComplaintRequestSchema>;

export const customerAddCommentRequestSchema = z.object({ body: z.string().min(1).max(2000) });

/** A clause as the form renders it, in the request language (180 §C1). */
export const returnFormClauseSchema = z.object({
  id: uuidSchema,
  revision: z.number().int(),
  mode: returnClauseModeSchema,
  label: z.string(),
  text: z.string(),
  linkUrl: z.string().url().nullable(),
});
export type ReturnFormClause = z.infer<typeof returnFormClauseSchema>;

/** `GET /api/v1/returns/form-config` (180 §C1, research R-21). */
export const returnFormConfigSchema = z.object({
  offPlatformComplaintsEnabled: z.boolean(),
  proofOfPurchaseRequired: z.boolean(),
  /** D-11 — the confirmation e-mail (`return_submitted`) is active. */
  confirmationEmailEnabled: z.boolean(),
  /** D-12 — the shop's day in `returns.time_zone`. */
  today: calendarDateSchema,
  clauses: z.array(returnFormClauseSchema),
  attachmentLimits: z.object({
    maxFileBytes: z.number().int(),
    maxSubmissionBytes: z.number().int(),
    maxFilesPerCase: z.number().int(),
    acceptedMimeTypes: z.array(z.string()),
  }),
});
export type ReturnFormConfig = z.infer<typeof returnFormConfigSchema>;

export const returnFormConfigQuerySchema = z.object({
  kind: returnKindSchema.optional(),
  orderId: uuidSchema.optional(),
});

// ---------------------------------------------------------------------------
// Clauses (180 US7, contracts/admin-api.md §B5)
// ---------------------------------------------------------------------------

const localizedClauseText = (max: number) => z.record(z.string().min(2), z.string().trim().min(1).max(max));
const localizedHttpsUrl = z.record(
  z.string().min(2),
  z.string().url().max(2000).refine((u) => u.startsWith('https://'), { message: 'https_required' }),
);

export const returnClauseAppliesToSchema = z.enum(['return', 'complaint', 'both']);

export const returnCaseClauseSchema = z.object({
  id: uuidSchema,
  label: localizedClauseText(120),
  text: localizedClauseText(5000),
  linkUrl: localizedHttpsUrl.nullable(),
  appliesTo: returnClauseAppliesToSchema,
  mode: returnClauseModeSchema,
  salesChannelId: uuidSchema.nullable(),
  weight: z.number().int(),
  isActive: z.boolean(),
  revision: z.number().int().positive(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type ReturnCaseClauseDto = z.infer<typeof returnCaseClauseSchema>;

export const createReturnCaseClauseRequestSchema = returnCaseClauseSchema
  .pick({ label: true, text: true, linkUrl: true, appliesTo: true, mode: true, salesChannelId: true, weight: true, isActive: true })
  .partial({ linkUrl: true, appliesTo: true, mode: true, salesChannelId: true, weight: true, isActive: true });
export type CreateReturnCaseClauseRequest = z.infer<typeof createReturnCaseClauseRequestSchema>;

export const updateReturnCaseClauseRequestSchema = createReturnCaseClauseRequestSchema.partial();
export type UpdateReturnCaseClauseRequest = z.infer<typeof updateReturnCaseClauseRequestSchema>;

// ---------------------------------------------------------------------------
// Reasons (US7)
// ---------------------------------------------------------------------------

export const reasonAppliesToSchema = z.enum(['return', 'complaint', 'both']);

export const returnReasonSchema = z.object({
  id: uuidSchema,
  label: z.record(z.string().min(2), z.string()),
  appliesTo: reasonAppliesToSchema,
  isActive: z.boolean(),
  weight: z.number().int(),
});
export type ReturnReasonDto = z.infer<typeof returnReasonSchema>;

export const returnReasonCreateSchema = z.object({
  label: z.record(z.string().min(2), z.string()),
  appliesTo: reasonAppliesToSchema,
  isActive: z.boolean().optional(),
  weight: z.number().int().optional(),
});

export const returnReasonUpdateSchema = z.object({
  label: z.record(z.string().min(2), z.string()).optional(),
  appliesTo: reasonAppliesToSchema.optional(),
  isActive: z.boolean().optional(),
  weight: z.number().int().optional(),
});

// ---------------------------------------------------------------------------
// Guest complaints (`specs/181-guest-complaints/` contracts/guest-api.md G1 – G10)
// ---------------------------------------------------------------------------

/** The storefront cookie that carries a guest session (research R-4). */
export const RETURNS_GUEST_SESSION_COOKIE = 'b2b_returns_guest';
/** The request header that carries a tracking token, never the URL (research R-5). */
export const RETURNS_TRACKING_TOKEN_HEADER = 'x-returns-tracking-token';
/** How long a verification link stays usable (FR-022). */
export const GUEST_VERIFICATION_LINK_VALID_MINUTES = 60;

/** G1 `GET /api/v1/returns/guest/availability` — off-platform ∧ guest complaints on the channel. */
export const guestAvailabilitySchema = z.object({ enabled: z.boolean() });
export type GuestAvailability = z.infer<typeof guestAvailabilitySchema>;

/** G2 `POST /api/v1/returns/guest/verifications`. `hp` is the honeypot (research R-8). */
export const guestVerificationRequestSchema = z.strictObject({
  email: z.string().trim().email().max(254),
  hp: z.string().max(200).optional(),
  /** The storefront's copy language; the e-mail uses the channel's. */
  language: z.string().trim().min(2).max(16).optional(),
});
export type GuestVerificationRequest = z.infer<typeof guestVerificationRequestSchema>;

/** G2's one answer, whatever happened to the address (FR-021). */
export const guestVerificationAcceptedSchema = z.object({ linkValidMinutes: z.number().int().positive() });
export type GuestVerificationAccepted = z.infer<typeof guestVerificationAcceptedSchema>;

/** G3 `POST /api/v1/returns/guest/sessions` — redeem a verification link. */
export const guestSessionRedeemRequestSchema = z.strictObject({ token: z.string().min(1).max(512) });
export type GuestSessionRedeemRequest = z.infer<typeof guestSessionRedeemRequestSchema>;

/** G3's answer: the storefront sets {@link RETURNS_GUEST_SESSION_COOKIE} from `sessionToken`. */
export const guestSessionSchema = z.object({
  sessionToken: z.string(),
  email: z.string(),
  expiresAt: isoDateTimeSchema,
});
export type GuestSession = z.infer<typeof guestSessionSchema>;

/** G5 `GET /api/v1/returns/guest/form-config` — 180's C1 for a complaint without an order. */
export const guestFormConfigSchema = returnFormConfigSchema.extend({
  /**
   * The active reasons a complaint may give, as `GET /api/v1/returns/reasons?kind=complaint`
   * answers a customer — that route needs a customer session, and the guest form has none
   * (181 batch 4; additive to G5, accepted by the lead on 2026-11-16).
   */
  reasons: z.array(returnReasonSchema),
  verifiedEmail: z.string(),
  sessionExpiresAt: isoDateTimeSchema,
  /** The guest confirmation cannot be switched off (FR-045). */
  confirmationEmailEnabled: z.literal(true),
});
export type GuestFormConfig = z.infer<typeof guestFormConfigSchema>;

/**
 * G7 `POST /api/v1/returns/guest/cases`. Strict at every level: a body naming an
 * account, an organization, an order or a channel is refused (FR-034), and the contact
 * carries no e-mail — it is the session's verified address (FR-031).
 */
export const createGuestComplaintRequestSchema = z.strictObject({
  kind: z.literal('complaint'),
  lines: z.array(offPlatformReturnLineSchema).min(1).max(REQUEST_LINE_ITEMS_MAX),
  purchase: z.strictObject({ proofNumber: z.string().trim().max(100).optional(), date: calendarDateSchema }),
  contact: z.strictObject({
    name: z.string().trim().min(1).max(200),
    phone: z.string().trim().max(40).optional(),
  }),
  returnAddress: returnAddressSnapshotSchema,
  ...createReturnCaseCommon,
  hp: z.string().max(200).optional(),
});
export type CreateGuestComplaintRequest = z.infer<typeof createGuestComplaintRequestSchema>;

/** G7's answer. The token is shown once on the success page (FR-036). */
export const guestCaseFiledSchema = z.object({
  reference: z.string(),
  trackingToken: z.string(),
  /** Where the confirmation went. */
  email: z.string(),
});
export type GuestCaseFiled = z.infer<typeof guestCaseFiledSchema>;

/** `details.limit` of `RETURN_GUEST_LIMIT_REACHED`. */
export const guestLimitSchema = z.enum(['cases_per_session', 'cases_per_address', 'comments_per_case']);
export type GuestLimit = z.infer<typeof guestLimitSchema>;

/** G8 `GET /api/v1/returns/track` — the tracking page. Customer-visible content only (FR-041). */
export const guestCaseViewSchema = z.object({
  reference: z.string(),
  kind: z.literal('complaint'),
  /** The label in the request language. */
  status: z.object({ code: z.string(), label: z.string() }),
  /** The page is read-only when true (FR-042). */
  isClosed: z.boolean(),
  submittedAt: isoDateTimeSchema,
  lines: z.array(
    z.object({
      productName: z.string(),
      quantity: z.number().int(),
      reasonLabel: z.string(),
      description: z.string(),
      serialNumber: z.string().nullable(),
    }),
  ),
  purchase: z.object({ proofNumber: z.string().nullable(), date: calendarDateSchema }),
  contact: z.object({ name: z.string(), email: z.string(), phone: z.string().nullable() }),
  returnAddress: returnAddressSnapshotSchema,
  /**
   * Issue #3777 — where to send the goods back: the shop's return address, while the complaint is
   * open and not settled. A complaint never says who pays for sending them (`costBearer` is never set).
   */
  returnShipping: returnShippingSchema.optional(),
  rmaNumber: z.string().nullable(),
  comments: z.array(
    z.object({ id: uuidSchema, authorKind: z.enum(['shop', 'you']), body: z.string(), createdAt: isoDateTimeSchema }),
  ),
  attachments: z.array(
    z.object({
      id: uuidSchema,
      type: returnAttachmentTypeSchema,
      filename: z.string(),
      sizeBytes: z.number().int(),
      lineIndex: z.number().int().nullable(),
    }),
  ),
  /** `null` while the case is open. */
  linkValidUntil: isoDateTimeSchema.nullable(),
  /**
   * Why the shop rejected the complaint, as the account case page shows it — customer-visible
   * text, not a staff note (owner ruling O-1, 2026-11-16; FR-041). `null` when there is none.
   */
  rejectionReason: z.string().nullable(),
  /**
   * Issue #3284 — how the case was settled, `null` until it is; the operator's note of it is
   * never here. Optional on the wire, so an older producer still parses.
   */
  resolutionType: resolutionTypeSchema.nullable().optional(),
});
export type GuestCaseView = z.infer<typeof guestCaseViewSchema>;

/** G9 `POST /api/v1/returns/track/comments`. */
export const guestCommentRequestSchema = z.strictObject({ body: z.string().min(1).max(2000) });
export type GuestCommentRequest = z.infer<typeof guestCommentRequestSchema>;

/** G10 `POST /api/v1/returns/track/attachments` — the multipart form's non-file fields. */
export const guestTrackingAttachmentFieldsSchema = z.object({
  type: returnAttachmentTypeSchema,
  lineIndex: z.coerce.number().int().min(0).max(REQUEST_LINE_ITEMS_MAX - 1).optional(),
});

/** A3 `POST /api/v1/admin/returns/:id/guest/tracking-link` — the answer. */
export const adminReissueTrackingLinkResultSchema = z.object({ trackingVersion: z.number().int().positive() });
export type AdminReissueTrackingLinkResult = z.infer<typeof adminReissueTrackingLinkResultSchema>;

/** A5 `POST /api/v1/admin/returns/:id/guest/erase` — an explicit, irreversible confirmation. */
export const adminEraseGuestDataRequestSchema = z.strictObject({ confirm: z.literal(true) });
export const adminEraseGuestDataResultSchema = z.object({ personalDataErasedAt: isoDateTimeSchema });
export type AdminEraseGuestDataResult = z.infer<typeof adminEraseGuestDataResultSchema>;

// ---------------------------------------------------------------------------
// Events (180 settings-emails-events.md §3)
// ---------------------------------------------------------------------------

/** Emitted by Command `return_case.create`, dispatched after commit. Ids only. */
export const RETURN_CASE_CREATED_EVENT = 'return_case.created.v1';

export const ReturnCaseCreatedEventV1Schema = z.strictObject({
  eventId: uuidSchema,
  occurredAt: isoDateTimeSchema,
  returnCaseId: uuidSchema,
  /** `null` exactly when `guest` (181, settings-emails-events.md §3). */
  organizationId: uuidSchema.nullable(),
  salesChannelId: uuidSchema,
  kind: returnKindSchema,
  offPlatform: z.boolean(),
  /** 181 — the case was filed by a guest without an account. */
  guest: z.boolean(),
});
export type ReturnCaseCreatedEventV1 = z.infer<typeof ReturnCaseCreatedEventV1Schema>;

/**
 * Emitted by `returns` once a case's settlement has committed — every resolution, money or not,
 * and a case without a platform order too. In-process only; ids, codes and the settled total, never
 * a person's data.
 *
 * Published by `specs/215-product-reviews/` (contracts/ports-and-events.md §1b), which also added
 * `orderId` (additive) so a subscriber can find what it holds about the order without reading this
 * module's tables.
 */
export const RETURN_REFUND_SETTLED_EVENT = 'return.refund.settled.v1';

export const ReturnRefundSettledEventV1Schema = z.strictObject({
  eventId: uuidSchema,
  occurredAt: isoDateTimeSchema,
  returnCaseId: uuidSchema,
  /** The case's order; `null` for a case without a platform order (`specs/180-off-platform-complaints/`). */
  orderId: uuidSchema.nullable(),
  /** The refund row the settlement wrote; `null` when no money moved through the platform. */
  refundId: uuidSchema.nullable(),
  resolutionType: z.string().nullable(),
  /** The settled total, in `currency`; `0` when no money moved. */
  amount: z.number(),
  /**
   * Issue #3395 — of a refund, the part of `amount` that is paid out. The rest only lowered what was
   * owed for the order on a credit limit, and no money left the shop for it. Absent on every other resolution.
   */
  paidOutAmount: z.number().optional(),
  currency: z.string(),
  settlementState: z.string().nullable(),
});
export type ReturnRefundSettledEventV1 = z.infer<typeof ReturnRefundSettledEventV1Schema>;

// ---------------------------------------------------------------------------
// Admin requests (US2 / US3)
// ---------------------------------------------------------------------------

export const adminTransitionRequestSchema = z.object({
  to: returnStatusCodeSchema,
  reason: z.string().max(2000).optional(),
});

export const adminRejectRequestSchema = z.object({ reason: z.string().min(1).max(2000) });

/**
 * The refusal of `notifyCustomer` on an internal comment
 * (`specs/180-off-platform-complaints/` FR-A21): the issue's message and the
 * `details.code` of the route's 422 `VALIDATION_FAILED`.
 */
export const NOTIFY_REQUIRES_CUSTOMER_VISIBLE = 'notify_requires_customer_visible';

export const adminAddCommentRequestSchema = z
  .object({
    body: z.string().min(1).max(2000),
    isCustomerVisible: z.boolean(),
    notifyCustomer: z.boolean(),
  })
  .refine((b) => !(b.notifyCustomer && !b.isCustomerVisible), {
    path: ['notifyCustomer'],
    message: NOTIFY_REQUIRES_CUSTOMER_VISIBLE,
    params: { code: NOTIFY_REQUIRES_CUSTOMER_VISIBLE },
  });
export type AdminAddCommentRequest = z.infer<typeof adminAddCommentRequestSchema>;

export const adminReturnRowSchema = returnCaseSummarySchema.extend({
  customerName: z.string().nullable(),
  organizationName: z.string().nullable(),
  /**
   * `specs/180-off-platform-complaints/` FR-A41: the *Authorized by* column,
   * resolved per page in one batched lookup. Not sortable
   * ({@link adminReturnsSortSchema} is unchanged).
   */
  authorizedBy: returnCaseAuthorizerSchema.nullable(),
  /** Issue #3412 — settled with money, and its corrective invoice was refused and is still to be issued or replaced. */
  correctionToIssue: z.literal(true).optional(),
  /** Issue #905 — the deadline to reimburse a consumer's withdrawal; absent once reimbursed, and on any other case. */
  reimbursement: returnReimbursementSchema.optional(),
  /**
   * The IANA zone the case's times are shown in: `reimbursement.dueAt` is also counted in it. On
   * every row since issue #905 (`submittedAt` is shown in it); an older server sent it only beside
   * `reimbursement`.
   */
  timeZone: z.string().optional(),
});
export type AdminReturnRow = z.infer<typeof adminReturnRowSchema>;

// ---------------------------------------------------------------------------
// Settlement (US5)
// ---------------------------------------------------------------------------

/** One order charge a settlement may refund (issue #876): the most that may be approved, and the amount prefilled. */
export const settlementChargeSchema = z.object({
  cap: z.number().finite(),
  approved: z.number().finite(),
});
export type SettlementCharge = z.infer<typeof settlementChargeSchema>;

/** Issue #2819 — see {@link settlementPrefillSchema}'s `correctiveInvoiceBasis`. */
export const correctiveInvoiceBasisSchema = z.enum(['platform_invoice', 'awaiting_first_invoice', 'issued_elsewhere']);
export type CorrectiveInvoiceBasis = z.infer<typeof correctiveInvoiceBasisSchema>;

/**
 * Issue #2903 — what is known of the money of an unfinished settlement:
 * - `moved` — the refund was made or the credit given;
 * - `unknown` — the gateway was asked and its answer is not known, or the
 *   module that knows is off: the money may have moved;
 * - `not_recorded` — the platform holds no record of it.
 */
export const settlementMoneyStateSchema = z.enum(['moved', 'unknown', 'not_recorded']);
export type SettlementMoneyState = z.infer<typeof settlementMoneyStateSchema>;

/** Issue #2903 — the modules that know what an earlier attempt at a settlement paid or issued. */
export const settlementWitnessSchema = z.enum(['payments', 'credit_limits', 'invoices']);
export type SettlementWitness = z.infer<typeof settlementWitnessSchema>;

/**
 * Issue #2903 — a settlement that was decided and not finished. Only the same
 * settlement can finish the case: sent back as {@link settlementRequestSchema},
 * these values do; anything else is refused `409 RETURN_SETTLEMENT_DECIDED`.
 */
export const settlementDecisionViewSchema = z.object({
  decidedAt: isoDateTimeSchema,
  resolutionType: z.enum(['refund', 'credit']),
  refundPaymentMethodId: uuidSchema.nullable(),
  createCorrectiveInvoice: z.boolean(),
  totalRefundAmount: z.number().finite(),
  deliveryRefundAmount: z.number().finite(),
  surchargeRefundAmount: z.number().finite(),
  items: z.array(
    z.object({
      returnCaseItemId: uuidSchema,
      approvedRefundAmount: z.number().finite(),
      /** What was withheld on the line; `null` when nothing was. */
      deduction: z
        .object({
          kind: deductionKindSchema,
          amount: z.number().finite(),
          /** `null` once erased with the customer's data. */
          reason: z.string().nullable(),
        })
        .nullable(),
    }),
  ),
  moneyState: settlementMoneyStateSchema,
  /** Issue #3757 — it pays nothing out, and lowers what is left to pay for an order without a recorded payment. */
  lowersAmountDue: z.literal(true).optional(),
  /** Issue #3395 — on an order still owed on a credit limit when it was decided. */
  creditDebt: returnCreditDebtSchema.optional(),
  /**
   * Issue #3412 — the corrective invoice it decided is refused now, so the
   * settlement cannot be finished with it. It may be finished without
   * ({@link settlementRequestSchema}'s `withoutCorrectiveInvoice`) once the money
   * is known to have moved, or the operator states that they paid it by hand.
   */
  correctionRefused: z.literal(true).optional(),
});
export type SettlementDecisionView = z.infer<typeof settlementDecisionViewSchema>;

/**
 * Issue #3419 — what the provider has reported as refunded on the order's other
 * paid payments that no confirmed refund of the platform explains. An unconfirmed one
 * of another return may still explain it. A hint for the operator:
 * it is never taken for the refund in question.
 */
export const reportedOnOtherPaymentsSchema = z.array(
  z.object({ amount: z.number().finite().positive(), currency: z.string().length(3) }),
);

/**
 * Issue #2903 — a refund asked of a payment gateway whose outcome nothing
 * confirms, and whether the operator may state that it was not made:
 * - `allowed`;
 * - `partly_reported` — the provider has reported refunds on the payment
 *   (`reported`) that no other return explains, and nothing says that they are
 *   this one;
 * - `corrected` — the case's corrective invoice was issued, which happens only
 *   after its money moved;
 * - `invoices_off` — `invoices` is switched off, and may know of such an invoice.
 *
 * That it **was** made may be stated in each of them.
 */
export const refundUnconfirmedSchema = z.object({
  amount: z.number().finite().nonnegative(),
  reported: z.number().finite().nonnegative(),
  notMade: z.enum(['allowed', 'partly_reported', 'corrected', 'invoices_off']),
  /**
   * Another refund of the payment was stated as made by an operator, so what the
   * provider reported says nothing about this one: the page warns of it.
   */
  otherStatedMade: z.literal(true).optional(),
  /** Issue #3419 — see {@link reportedOnOtherPaymentsSchema}. Absent: nothing. */
  reportedOnOtherPayments: reportedOnOtherPaymentsSchema.optional(),
});
export type RefundUnconfirmed = z.infer<typeof refundUnconfirmedSchema>;

/**
 * Issue #3419 — `GET` and `POST /api/v1/admin/returns/:id/refund-statement`: the
 * refund a gateway was asked for on a case that has ended since (settled another
 * way, rejected, cancelled). `unconfirmed`: nothing confirms it, it holds money
 * against its payment, and the operator may state once what became of it. `made`:
 * the customer was paid beyond what the case was settled with. The read answers
 * `null` when there is nothing to say. For the administrator only.
 */
export const closedCaseRefundSchema = z.object({
  /** `settled`: the return was settled with this refund; answered only with `excess` (issue #3342). */
  outcome: z.enum(['unconfirmed', 'made', 'not_made', 'settled']),
  /** Issue #3342 — see {@link PaymentRefundRecordView.excess}. */
  excess: z.object({ refunded: z.number().finite(), accounted: z.number().finite() }).optional(),
  /** Issue #3342 — the case is open: nothing is settled, and the statement took a started settlement back. */
  open: z.literal(true).optional(),
  /**
   * Issue #3342 — it was stated that no refund was made, and the provider has
   * reported one since (`reported`) that no other refund explains.
   */
  reportedAfterStatement: z.literal(true).optional(),
  amount: z.number().finite().nonnegative(),
  currency: z.string().length(3),
  /** When the gateway was first asked. */
  askedAt: isoDateTimeSchema.nullable(),
  /** What the provider reported on the payment that no other refund explains. */
  reported: z.number().finite().nonnegative(),
  otherStatedMade: z.literal(true).optional(),
  reportedOnOtherPayments: reportedOnOtherPaymentsSchema.optional(),
  /** What the operator stated; `null` while nobody did. */
  statement: z
    .object({
      /** The administrator's name; `null` when it is not known any more. */
      by: z.string().nullable(),
      at: isoDateTimeSchema,
      /** `null` once the customer's data was erased. */
      reason: z.string().nullable(),
      /** Of a refund that was made: the provider's reference and its day. */
      reference: z.string().nullable(),
      date: calendarDateSchema.nullable(),
    })
    .nullable(),
});
export type ClosedCaseRefund = z.infer<typeof closedCaseRefundSchema>;

const statementReasonSchema = z.string().trim().min(1).max(500);
export const closedCaseRefundStatementRequestSchema = z.discriminatedUnion('outcome', [
  z
    .object({
      outcome: z.literal('made'),
      reference: z.string().trim().min(1).max(128),
      date: calendarDateSchema,
      reason: statementReasonSchema,
    })
    .strict(),
  z
    .object({
      outcome: z.literal('not_made'),
      reason: statementReasonSchema,
      /**
       * The amount the operator saw the provider report that nothing explains (`reported`),
       * and stated not to be this refund. Refused as `partly_reported` when more or less is
       * reported by the time the statement is written.
       */
      reportedSeen: z.number().finite().positive().optional(),
    })
    .strict(),
]);
export type ClosedCaseRefundStatementRequest = z.infer<typeof closedCaseRefundStatementRequestSchema>;

/**
 * Issue #3757 — what a refund does on an order with no recorded payment:
 * - `amount_due_lowered` — nothing is paid out, and what the customer has to pay for the order goes down;
 * - `payment_received` — the operator states that the money did arrive, so it is refunded.
 */
export const paymentNotRecordedChoiceSchema = z.enum(['amount_due_lowered', 'payment_received']);
export type PaymentNotRecordedChoice = z.infer<typeof paymentNotRecordedChoiceSchema>;

export const settlementPrefillSchema = z.object({
  /**
   * Issue #2903 — present when this case's settlement was decided and not
   * finished: the form is then read-only, and offers only to finish it.
   */
  decision: settlementDecisionViewSchema.optional(),
  /**
   * Issue #2903 — present, and never empty, when an earlier attempt may have
   * paid or issued something these switched-off modules would know of. The
   * settlement is refused `409 RETURN_EARLIER_ATTEMPT_UNKNOWN` until they are
   * on, or until the operator states `nothingDoneEarlier`.
   */
  earlierAttemptUnknownTo: z.array(settlementWitnessSchema).optional(),
  /**
   * Issue #2903 — with `earlierAttemptUnknownTo`: this case's corrective invoice
   * was issued, which happens only after its money moved. The operator cannot
   * state otherwise; the modules have to be switched on.
   */
  earlierCorrectionIssued: z.literal(true).optional(),
  /**
   * Issue #2903 — a gateway was asked to refund this case and nothing confirms
   * its answer. The operator may state `refundMade`, or `refundNotMade` where
   * `notMade` is `allowed`.
   */
  refundUnconfirmed: refundUnconfirmedSchema.optional(),
  /**
   * Issue #3395 — present on an open case whose order was bought on a credit
   * limit and is not marked as paid. `owed`: what the Organization still owes for
   * the order, which the settlement lowers first; a refund pays out only what the
   * return is worth above it. `null` while `credit_limits` cannot say, and the
   * settlement as a refund or a credit is then refused.
   */
  creditDebt: z.object({ owed: z.number().finite().nonnegative().nullable() }).optional(),
  /**
   * Issue #3757 — present on an open case whose order has no recorded payment, and is not owed on a
   * credit limit. A settlement as a refund or a credit then has to say `paymentNotRecorded`.
   */
  paymentNotRecorded: z.literal(true).optional(),
  /**
   * Issue #3765 — present with `paymentNotRecorded` when another return of the order was settled on the
   * statement that the money did arrive: that return's reference. This one then takes
   * `payment_received` only; `amount_due_lowered` is refused `409 RETURN_PAYMENT_STATED_RECEIVED`.
   */
  paymentStatedReceivedBy: z.string().optional(),
  /** Issue #3765 — with `paymentNotRecorded`: money a provider reported that matched no amount due, oldest first. */
  unmatchedPayments: z.array(unmatchedPaymentSchema).optional(),
  currency: z.string().length(3),
  /**
   * Every resolution, always: a client that predates the consent gate keeps
   * working, and the settlement's `422` is the boundary
   * (`RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED`).
   */
  resolutionOptions: z.array(resolutionTypeSchema),
  /**
   * Issue #905 — on an open complaint about the last products of an order the consumer has otherwise
   * withdrawn from: what they paid for delivery and the surcharge. A complaint gives back neither.
   */
  chargesNotReturned: z.object({ delivery: z.number().finite(), surcharge: z.number().finite() }).optional(),
  /** The resolution the form starts on (issue #905): `refund`. */
  defaultResolution: resolutionTypeSchema,
  /**
   * The resolutions this case cannot settle as until the consumer's consent is
   * recorded (issue #905, design D1): on a consumer withdrawal, every one but a
   * refund and the one consented to; empty on any other case.
   */
  consentRequiredFor: z.array(resolutionTypeSchema),
  /**
   * The order's own payment method, which a refund proposes (Directive 2011/83
   * art. 13(1), "the same means of payment"). `null` when the order cannot be
   * read.
   */
  defaultRefundPaymentMethodId: uuidSchema.nullable(),
  /**
   * Issue #905 — present on an open consumer withdrawal while the customer's consent to another
   * way of refunding is not on record: the payment methods a refund may go by without it — the
   * order's own and, for an order paid by bank transfer, every bank transfer. Any other is refused
   * (`RETURN_REFUND_METHOD_CONSENT_REQUIRED`). Left out: no consent is needed.
   */
  refundMethodsWithoutConsent: z.array(uuidSchema).optional(),
  items: z.array(
    z.object({
      returnCaseItemId: uuidSchema,
      productName: z.string(),
      quantity: z.number().int().positive(),
      defaultRefundAmount: z.number().finite(),
      /**
       * Issue #905 — the most that may be approved, where it is more than the default: a consumer
       * withdraws from units whose price was reduced, and the default leaves the reduction out.
       */
      maxRefundAmount: z.number().finite().optional(),
      approvedRefundAmount: z.number().finite(),
      /**
       * Issue #921 — on an open return: the complaints of the same order line that
       * were settled with money, at what each was approved for on it. The platform
       * cannot tell whether the unit coming back is the one they compensated, so
       * the operator decides whether to lower the amount. Absent when there is none.
       */
      earlierComplaints: z
        .array(z.object({ returnCaseId: uuidSchema, reference: z.string(), amount: z.number().finite() }))
        .optional(),
      /**
       * Issue #2787 — on an open return line, the kinds an amount withheld on it
       * may be declared as: `['fee', 'damages']`, or `['damages']` on a refused
       * parcel, where there was no supply to charge a fee with VAT on. Absent on
       * a complaint line, which withholds nothing, and on a settled case.
       */
      allowedDeductionKinds: z.array(deductionKindSchema).optional(),
    }),
  ),
  /**
   * Issue #2787 — on an open return case: whether a debit note can be issued
   * at settlement now (`invoices` is on). `false` warns that damages would be
   * recorded with the note `unavailable`, to be issued from the case later.
   */
  debitNoteAvailable: z.boolean().optional(),
  /**
   * Issue #876 — the order's charges the case may refund: present only on a
   * consumer's withdrawal that completes the order, and each charge only when
   * its cap is above 0. `cap` is what was paid for it less what earlier cases
   * refunded — the most the operator may approve; `approved` is what settles
   * if the field is omitted: the cap within the withdrawal window (the
   * statutory 14 days or the channel's longer free-return window), `0`
   * outside it. On a settled case `cap` equals `approved`, and a charge settled
   * at 0 is left out; the cap at settlement is recorded in the
   * `return.settled` audit entry.
   */
  charges: z
    .object({
      delivery: settlementChargeSchema.optional(),
      surcharge: settlementChargeSchema.optional(),
    })
    .optional(),
  /**
   * Issues #2754, #2787, #2819 — on an open case with an order, whether the
   * settlement may switch the correction off. `true` when the order has a VAT
   * invoice the platform issued: a settlement with money lowers its value, so
   * the correction is mandatory and `createCorrectiveInvoice: false` is
   * refused `422 VALIDATION_FAILED`, `details.code`
   * `corrective_invoice_required`. `true` as well when the order has no VAT
   * invoice yet, a refused parcel excepted: the correction is issued straight
   * after that invoice, and `createCorrectiveInvoice: false` is ignored.
   * `false` otherwise; absent on a settled or an off-platform case.
   * {@link settlementPrefillSchema}'s `correctiveInvoiceBasis` says which.
   */
  correctiveInvoiceRequired: z.boolean().optional(),
  /**
   * Issue #2819 — why the correction is, or is not, the settlement's to
   * decide, beside `correctiveInvoiceRequired`:
   * - `platform_invoice` — required: the platform issued the order's VAT invoice;
   * - `awaiting_first_invoice` — required: the order has no VAT invoice yet, and
   *   the correction follows it;
   * - `issued_elsewhere` — not required: the order's VAT invoice was imported
   *   from an ERP, or `invoices` is off. The correction is issued where that
   *   invoice was.
   * Absent where nothing is corrected (a refused parcel before the first VAT
   * invoice) and wherever `correctiveInvoiceRequired` is.
   */
  correctiveInvoiceBasis: correctiveInvoiceBasisSchema.optional(),
});
export type SettlementPrefill = z.infer<typeof settlementPrefillSchema>;

export const settlementRequestSchema = z.object({
  resolutionType: resolutionTypeSchema,
  lines: z
    .array(
      z.object({
        returnCaseItemId: uuidSchema,
        approvedRefundAmount: twoDecimalAmount(z.number().finite().nonnegative()),
        /**
         * Issue #2787 — what the amount withheld on a return line is, when
         * `approvedRefundAmount` is below the line's effective default: a `fee`
         * (in the sale, with VAT) or `damages` (a debit note, outside VAT).
         * Absent: `fee`, as in 0.117.0. Refused on a line that withholds
         * nothing and on a complaint line (`deduction_not_applicable`).
         */
        deductionKind: deductionKindSchema.optional(),
        /** Issue #2787 — what was withheld, in the operator's words; required when the line withholds an amount. */
        deductionReason: z.string().trim().min(1).max(200).optional(),
      }),
    )
    // A case line named twice is refused before anything moves (issue #417,
    // review of PR #423): the refund would sum both entries and the correction
    // keep one, refusing only after the gateway had refunded.
    .superRefine((lines, ctx) => {
      const seen = new Set<string>();
      lines.forEach((line, index) => {
        if (seen.has(line.returnCaseItemId)) {
          ctx.addIssue({ code: 'custom', path: [index, 'returnCaseItemId'], message: 'duplicate_line' });
        }
        seen.add(line.returnCaseItemId);
      });
    })
    .default([]),
  /** Required for a refund that pays something out (issues #3395, #3757). */
  refundPaymentMethodId: uuidSchema.optional(),
  /**
   * Issue #3395 — what the caller expects a refund to pay out: the return's value,
   * less what it lowers a debt on a credit limit by. Anything else than what is
   * to be paid out is refused `422 RETURN_PAYOUT_MISMATCH`. Left out, the
   * settlement works it out. Ignored for the other resolutions, and when a
   * settlement decided earlier is finished. {@link settlementPreviewSchema} answers it as `paidOut`.
   */
  payoutAmount: twoDecimalAmount(z.number().finite().nonnegative()).optional(),
  /**
   * Issue #3757 — required for a refund or a credit of an order with no recorded payment (the prefill
   * says `paymentNotRecorded`); without it the settlement is refused `422 RETURN_PAYMENT_NOT_RECORDED`.
   * `amount_due_lowered` is for a refund only: it takes no payment method, pays nothing out, and is
   * refused with damages withheld. When the order has been paid since, it is refused `409
   * RETURN_PAYMENT_RECORDED`. `payment_received` settles as on a paid order, and does not mark the
   * order as paid; it is ignored when the order's payment is recorded. An order owed on a credit limit
   * ignores both. `amount_due_lowered` is refused `409 RETURN_PAYMENT_STATED_RECEIVED` when another
   * return of the order was settled as `payment_received`.
   */
  paymentNotRecorded: paymentNotRecordedChoiceSchema.optional(),
  /**
   * Issue #2903 — the operator checked that nothing was paid or issued for the
   * order's earlier returns by an attempt that did not finish. Asked for only
   * where the prefill says so (`earlierAttemptUnknownTo`), kept in the audit
   * log, and ignored elsewhere.
   */
  nothingDoneEarlier: z.literal(true).optional(),
  /**
   * Issue #2903 — the operator checked with the payment provider that this
   * case's unconfirmed refund was not made; the case is then settled as this
   * request says. Kept in the audit log, and ignored where the prefill does not
   * say `refundUnconfirmed`. Refused `409 RETURN_REFUND_STATEMENT_REFUSED` where
   * its `notMade` is not `allowed`.
   */
  refundNotMade: z.literal(true).optional(),
  /**
   * Issues #2903, #3342 — the operator checked with the payment provider that
   * this case's unconfirmed refund **was** made: its reference there, and the day
   * it was made. It is recorded as issued, no gateway is asked, and the
   * settlement goes on. Kept in the audit log. Refused `409
   * RETURN_REFUND_STATEMENT_REFUSED` when no refund of the case is unconfirmed,
   * because the settlement would then send the money.
   */
  refundMade: z
    .object({ reference: z.string().trim().min(1).max(128), date: calendarDateSchema })
    .strict()
    .optional(),
  /**
   * Issue #3412 — finishes a started settlement without its corrective invoice,
   * which is refused now. No money is asked for. With `document`, the one that
   * replaces the correction, the correction is `replaced`; without it, it stays
   * to be issued (`failed`) and the case is listed until it is. Refused `409
   * RETURN_CORRECTION_WAIVER_REFUSED`, `details.code`: `not_started`,
   * `correction_possible`, `money_not_moved` or `future_date`.
   */
  withoutCorrectiveInvoice: z
    .object({
      /** The operator paid the refund by hand, which nothing on the platform records. */
      refundPaidByHand: z.literal(true).optional(),
      document: correctionReplacementSchema.optional(),
    })
    .strict()
    .optional(),
  /**
   * Whether a refund or a credit issues its corrective invoice; `true` when
   * omitted. Issue #2819 — `false` is refused `422 VALIDATION_FAILED`,
   * `details.code` `corrective_invoice_required`, before any money moves, when
   * the order has a VAT invoice the platform issued; ignored when the order
   * has no VAT invoice yet (issues #2754, #2787). A replacement or a repair
   * moves no money and issues none either way.
   */
  createCorrectiveInvoice: z.boolean().optional(),
  /**
   * Issue #876 — what the case refunds of the order's delivery cost and of its
   * payment surcharge (ruling Q2 on PR #965):
   * - omitted: the default recomputed under the order's lock (the full amount
   *   within the withdrawal window, 0 outside it);
   * - present: settled exactly as sent, 0 included, when it is at most the cap
   *   (art. 13(2): a premium delivery reduced to the standard one);
   * - above the cap: refused `422 refund_exceeds_paid`, with nothing written.
   * Only a consumer's withdrawal that completes the order, settled with a
   * refund or a credit, has a cap above 0. This deliberately differs from the
   * line rule, where an amount equal to a default means the default approved.
   */
  deliveryRefundAmount: twoDecimalAmount(z.number().finite().nonnegative()).optional(),
  surchargeRefundAmount: twoDecimalAmount(z.number().finite().nonnegative()).optional(),
  /** 180 FR-B33a — how a `settled_outside` case was settled; required for that resolution. */
  resolutionNote: z.string().trim().min(1).max(2000).optional(),
});
export type SettlementRequest = z.infer<typeof settlementRequestSchema>;

/**
 * `POST /api/v1/admin/returns/:id/alternative-consent` (issue #905, design D1):
 * the operator records that the consumer agreed to `resolution`, when, and the
 * evidence. The moment may not be in the future, nor before the case was filed.
 */
export const recordAlternativeConsentRequestSchema = z.object({
  resolution: alternativeResolutionSchema,
  consentGivenAt: isoDateTimeSchema,
  /** Where the consent is documented, e.g. "Customer's e-mail of 10 Nov 2026, ticket #123". */
  note: z.string().trim().min(1).max(2000),
});
export type RecordAlternativeConsentRequest = z.infer<typeof recordAlternativeConsentRequestSchema>;

/**
 * `PUT /api/v1/admin/returns/:id/refund-account` (issue #905): the operator records the account the
 * consumer gave by e-mail or telephone, and their consent to a transfer. Without `consent` the one
 * on record stays for the same number and goes with another.
 */
export const recordRefundAccountRequestSchema = z.object({
  accountNumber: z.string().trim().min(1).max(BANK_ACCOUNT_NUMBER_INPUT_MAX),
  consent: z.object({ givenAt: isoDateTimeSchema, note: z.string().trim().min(1).max(2000) }).optional(),
});
export type RecordRefundAccountRequest = z.infer<typeof recordRefundAccountRequestSchema>;

/**
 * `PUT /api/v1/admin/returns/:id/delivery-refused` (issue #2787): the operator
 * marks a return case *Parcel refused — never delivered*, or clears the mark.
 * Refused once the case is settled (`409 INVALID_TRANSITION`,
 * `details.code: 'delivery_refused_frozen'`) or closed (`case_closed`), and on a
 * complaint (`422 VALIDATION_FAILED`, `delivery_refused_not_a_return`). Answers
 * the case detail.
 */
export const setDeliveryRefusedRequestSchema = z.object({
  deliveryRefused: z.boolean(),
});
export type SetDeliveryRefusedRequest = z.infer<typeof setDeliveryRefusedRequestSchema>;

/**
 * What became of the corrective invoice a settlement asked for (#135).
 *
 * Both outcomes are stated. A settled return on an order that was never
 * invoiced corrects no VAT document, and this says so with a reason instead of
 * leaving the caller to read it out of a missing id — reading absence is how
 * the never-invoiced path came to emit a document that corrected nothing.
 */
export const settlementCorrectiveInvoiceSchema = z.discriminatedUnion('issued', [
  z.object({
    issued: z.literal(true),
    invoiceId: uuidSchema,
    number: z.string(),
  }),
  z.object({
    issued: z.literal(false),
    /** `order_not_invoiced` — the order carries no VAT invoice to correct. */
    /**
     * Issue #3412 — `refused`: finished without it, and it is still to be issued;
     * `replaced`: the operator entered the document that stands in for it.
     */
    reason: z.enum(['order_not_invoiced', 'refused', 'replaced']),
  }),
]);
export type SettlementCorrectiveInvoice = z.infer<typeof settlementCorrectiveInvoiceSchema>;

export const settlementResultSchema = z.object({
  totalRefundAmount: z.number().finite(),
  refund: z
    .object({
      settlementState: settlementStateSchema,
      externalReference: z.string().nullable().optional(),
      failureReason: z.string().nullable().optional(),
    })
    .optional(),
  correctiveInvoiceId: uuidSchema.nullable().optional(),
  /** Present whenever a correction was asked for — issued or not (#135). */
  correctiveInvoice: settlementCorrectiveInvoiceSchema.optional(),
  creditLimitTopupApplied: z.boolean().optional(),
});
export type SettlementResult = z.infer<typeof settlementResultSchema>;

/**
 * Issue #3859 — what a settlement still lacks, though nothing in it is wrong. Its figures stand;
 * the settlement itself is refused until it is given.
 */
export const settlementMissingCodeSchema = z.enum([
  /** A refund pays something out and names no payment method. */
  'payment_method',
  /** The customer's consent to be refunded by the chosen method is not on record. */
  'refund_method_consent',
  /** An amount is withheld on `returnCaseItemId`, and nothing says for what. */
  'deduction_reason',
  /** The order has no recorded payment, and nothing says what became of the money (`paymentNotRecorded`). */
  'payment_not_recorded',
  /** `nothingDoneEarlier`, asked for where the prefill says `earlierAttemptUnknownTo`. */
  'nothing_done_earlier',
  /** A `settled_outside` case says nothing of how it was settled (`resolutionNote`). */
  'resolution_note',
  /**
   * Issue #4006 — the settlement would issue a debit note for damages, and the seller's company data
   * it needs is not filled in; the settlement refuses it as `INVOICE_SELLER_DATA_MISSING`.
   */
  'seller_data',
]);
/**
 * What a settlement still lacks.
 *
 * @extensible unknown values: show the figures, and let the settlement's own refusal say what is missing.
 */
export type SettlementMissingCode = z.infer<typeof settlementMissingCodeSchema>;

export const settlementMissingSchema = z.object({
  code: settlementMissingCodeSchema,
  returnCaseItemId: uuidSchema.optional(),
});
export type SettlementMissing = z.infer<typeof settlementMissingSchema>;

/**
 * Issue #3859 — what a settlement would come to, answered by
 * `POST /api/v1/admin/returns/:id/settlement/preview` to the settlement's own body
 * ({@link settlementRequestSchema}). The step that decides the settlement works it out, and nothing is
 * written, sent or locked, so another write may still change it: a refund that sends `paidOut` back as
 * `payoutAmount` is refused when it did.
 *
 * `total` = `goods` + `delivery` + `surcharge`. Of a refund or a credit it is also
 * `debtLowered` + `amountDueLowered` + `credited` + `paidOut`.
 */
export const settlementPreviewSchema = z.object({
  currency: z.string().length(3),
  resolutionType: resolutionTypeSchema,
  /** What the case is settled at: the settlement's `totalRefundAmount`. */
  total: z.number().finite().nonnegative(),
  goods: z.number().finite().nonnegative(),
  delivery: z.number().finite().nonnegative(),
  surcharge: z.number().finite().nonnegative(),
  /** What the operator withholds of the goods; not part of `total`. */
  withheld: z.number().finite().nonnegative(),
  /** What lowers the debt for the order on a credit limit. */
  debtLowered: z.number().finite().nonnegative(),
  /** What lowers the amount to pay of an order with no recorded payment. */
  amountDueLowered: z.number().finite().nonnegative(),
  /** What a credit gives beyond the debt it lowers. */
  credited: z.number().finite().nonnegative(),
  /** What a refund pays out to the customer. */
  paidOut: z.number().finite().nonnegative(),
  /** Who sends `paidOut`: the payment gateway the order was paid with, or a person. `null`: nothing is paid out. */
  paidOutBy: z.enum(['gateway', 'hand']).nullable(),
  /** What the settlement still asks for; empty when nothing is missing. */
  missing: z.array(settlementMissingSchema),
});
export type SettlementPreview = z.infer<typeof settlementPreviewSchema>;

// ---------------------------------------------------------------------------
// Return delivery methods + shipments (US6)
// ---------------------------------------------------------------------------

export const returnDeliveryMethodSchema = z.object({
  id: uuidSchema,
  deliveryMethodId: uuidSchema,
  returnCost: z.number().finite().nonnegative(),
  currency: z.string().length(3),
  isActive: z.boolean(),
});
export type ReturnDeliveryMethodDto = z.infer<typeof returnDeliveryMethodSchema>;

export const returnDeliveryMethodCreateSchema = z.object({
  deliveryMethodId: uuidSchema,
  returnCost: twoDecimalAmount(z.number().finite().nonnegative()),
  currency: z.string().length(3),
  isActive: z.boolean().optional(),
});

export const returnDeliveryMethodUpdateSchema = z.object({
  returnCost: twoDecimalAmount(z.number().finite().nonnegative()).optional(),
  currency: z.string().length(3).optional(),
  isActive: z.boolean().optional(),
});

export const selectReturnDeliveryMethodRequestSchema = z.object({
  returnDeliveryMethodId: uuidSchema,
});

export const selectReturnDeliveryMethodResultSchema = z.object({
  appliedReturnCost: z.number().finite(),
  returnCostBearer: returnCostBearerSchema,
  currency: z.string().length(3),
});

export const returnShipmentDirectionSchema = z.enum(['inbound', 'replacement']);

export const returnShipmentSchema = z.object({
  id: uuidSchema,
  direction: returnShipmentDirectionSchema,
  deliveryMethodId: uuidSchema.nullable(),
  externalReference: z.string().nullable(),
  status: z.enum(['pending', 'received', 'failed']),
  createdAt: isoDateTimeSchema,
});
export type ReturnShipmentDto = z.infer<typeof returnShipmentSchema>;

export const createReturnShipmentRequestSchema = z.object({
  direction: returnShipmentDirectionSchema,
  deliveryMethodId: uuidSchema.optional(),
  externalReference: z.string().max(128).optional(),
});

// ---------------------------------------------------------------------------
// Admin list, bulk actions, saved views, export (US8)
// ---------------------------------------------------------------------------

export const adminReturnsSortSchema = z.enum([
  'submittedAt:asc',
  'submittedAt:desc',
  'rmaNumber:asc',
  'rmaNumber:desc',
  'reimbursementDueAt:asc',
  'reimbursementDueAt:desc',
]);

/** The states the returns list filters by, comma-separated in the query. */
export const reimbursementFilterSchema = reimbursementStateSchema.exclude(['reimbursed']);
export type ReimbursementFilter = z.infer<typeof reimbursementFilterSchema>;

export const adminReturnsListQuerySchema = z.object({
  /** Comma-separated status codes. */
  status: z.string().optional(),
  kind: returnKindSchema.optional(),
  rmaNumber: z.string().optional(),
  /**
   * 180 FR-B35, widened by 181 (admin-api.md A1) — absent = all; `platform` = with an
   * order; `off_platform` = every case without a platform order (180's meaning, so its
   * saved views keep it); `off_platform_customer` = without an order, filed by a
   * customer; `guest` = filed by a guest without an account.
   */
  origin: z.enum(['platform', 'off_platform', 'off_platform_customer', 'guest']).optional(),
  /** Issue #3412 — `to_issue`: the cases whose corrective invoice was refused and is still to be issued or replaced. */
  correction: z.enum(['to_issue']).optional(),
  /** Issue #905 — where a consumer's withdrawal stands against its deadline: comma-separated {@link reimbursementFilterSchema} values. */
  reimbursement: z
    .string()
    .optional()
    .refine((v) => !v || v.split(',').every((s) => reimbursementFilterSchema.safeParse(s).success), 'Unknown reimbursement state.'),
  q: z.string().optional(),
  sort: adminReturnsSortSchema.optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(200).optional(),
});
export type AdminReturnsListQuery = z.infer<typeof adminReturnsListQuerySchema>;

export const adminReturnsListResponseSchema = z.object({
  rows: z.array(adminReturnRowSchema),
  total: z.number().int().nonnegative(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
});
export type AdminReturnsListResponse = z.infer<typeof adminReturnsListResponseSchema>;

export const bulkTransitionRequestSchema = z.object({
  ids: z.array(uuidSchema).min(1),
  to: returnStatusCodeSchema,
  reason: z.string().max(2000).optional(),
});

/**
 * `GET /api/v1/admin/returns/notification-health` (`specs/180-off-platform-complaints/`
 * D-7, research R-22): where the new-case e-mail goes to nobody. `global` — the
 * global `returns.new_case_recipients` holds no valid address; `salesChannelIds`
 * — the channels whose effective value (the channel's, else the global) holds none.
 */
export const returnNotificationHealthSchema = z.object({
  recipientsMissing: z.object({
    global: z.boolean(),
    salesChannelIds: z.array(uuidSchema),
  }),
});
export type ReturnNotificationHealth = z.infer<typeof returnNotificationHealthSchema>;

/**
 * `GET /api/v1/admin/returns/withdrawal-readiness` (issue #905): private customers can order, and no
 * product is marked as returnable, so none of them can withdraw from a contract in the shop.
 */
export const returnWithdrawalReadinessSchema = z.object({ returnableProductsMissing: z.boolean() });
export type ReturnWithdrawalReadiness = z.infer<typeof returnWithdrawalReadinessSchema>;

export const bulkTransitionResultSchema = z.object({
  moved: z.array(uuidSchema),
  skipped: z.array(z.object({ id: uuidSchema, reason: z.string() })),
});
export type BulkTransitionResult = z.infer<typeof bulkTransitionResultSchema>;

// Saved list views on the return list (#312) use the shared shapes in
// `saved-list-views.ts`: `createReturnSavedViewRequestSchema`,
// `updateReturnSavedViewRequestSchema` and `savedListViewSchema`.

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The refund seam, published early (feature 075, Phase P).
//
// `returns` declares this shape and `payments` — through the four gateway
// modules — implements it. That direction is deliberate (R-03) and publishing
// it keeps it: the consumer states what it needs and the gateways satisfy it.
//
// It lands in the first Phase-P wave rather than the third, where the rest of
// `returns`' ports sit, because `payments` is a first-wave provider and its
// `GatewayRefundHandler` is written against these two shapes. Publishing the
// handler without them would leave the contract naming a file in a module.
// ---------------------------------------------------------------------------

export interface PaymentRefundInput {
  orderId: string;
  amount: number;
  currency: string;
  paymentMethodId?: string;
  /** Idempotency key (the return case id) so retries do not double-refund. */
  idempotencyKey: string;
}

export interface PaymentRefundResult {
  /**
   * `failed` is a **definite refusal before any money moved**. An unknown result
   * — a timeout, a lost connection, an error after the gateway accepted the
   * refund — is not a result: the handler throws, and the refund is asked for
   * again under the same key (issue #2903).
   */
  state: 'issued' | 'pending_manual' | 'failed';
  /**
   * Set with `failed` when the gateway's own answer says that no money moved for
   * this key. Without it, or on a repeated request, the refund stays unconfirmed:
   * the platform allows no other way of paying until it is issued, or the operator
   * states that it was not made. An answer that the refund was already made, is a
   * duplicate, or has an expired key does not say it.
   */
  nothingMoved?: true;
  /**
   * Issue #905 — with `issued`: the money went out, so nobody has to send it. The
   * platform's `payments` sets it for every refund a gateway made; the gateway's
   * handler does not. Without it an `issued` refund is one that a person sends,
   * and the case asks the operator to confirm the payout.
   */
  moneySent?: true;
  externalReference?: string | null;
  providerDetails?: Record<string, unknown>;
  failureReason?: string;
}

/**
 * A Command of the module that owns a settlement's money, which `returns` hands
 * unchanged to `ctx.run` as a child of its own (issue #3342). Named structurally,
 * because this package names no `EntityManager`; its `run` belongs to the bus.
 */
export interface SettlementChildCommand<TResult> {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  run(ctx: never): Promise<{ readonly result: TResult }>;
}

/**
 * Container name: `paymentStatementReasonErasurePort`. Owner: `payments`.
 *
 * Issue #3915 — what the erasure of an anonymised customer's returns asks of
 * `payments`: clear the reasons operators stated about the refunds under these
 * keys ({@link PaymentRefundPort.stateMade}). The outcome, who stated it, when,
 * and the provider's reference stay.
 *
 * `payments` checks for itself and refuses an account that is not anonymised.
 * It takes one without a record, because a reason can be stated after the case
 * was erased. That the keys are of this account's cases is the caller's to say:
 * a case may be about a colleague's order, and an account can change its
 * Organization, so the order does not tell. No e-mail, no job, no event. Run it
 * in the system scope.
 */
export interface PaymentStatementReasonErasurePort {
  /** The next page of the keys that still have a stated reason, in the database's order, after `after`. */
  listStated(page: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]>;
  /** Answers how many reasons were cleared; a repeat clears none. */
  eraseForAccount(customerAccountId: string, idempotencyKeys: readonly string[]): Promise<number>;
}

/**
 * Container name: `paymentRefundPort`. Owner: `payments`.
 *
 * The interface through which `returns` asks the payments domain to return
 * funds. The implementation resolves the order's payment and, where the method
 * supports an automatic refund, issues it; otherwise it reports
 * `pending_manual` so an operator settles it out of band (feature 046 FR-035).
 *
 * `pending_manual` is the degrade, and it is in the return type rather than in
 * a caller's `catch` — which is what makes an absent or switched-off gateway
 * leave the obligation on the platform's books, named, instead of dropping it.
 */
export interface PaymentRefundPort {
  refund(input: PaymentRefundInput): Promise<PaymentRefundResult>;
  /**
   * Issue #2903 — the operator checked with the provider that the unconfirmed
   * refund under this key was not made. It then counts as failed. `false`, with
   * nothing changed, when no refund is recorded or the gateway has answered.
   *
   * `statement` (issue #3419) — for a refund nothing is paid under any more: why,
   * kept with who and when. It is taken once, so a second one answers `false`.
   * `despiteReported`: the amount the operator saw the provider report that nothing
   * explains, a two-place decimal string. A report of any other amount, or of any
   * without it, refuses the statement: `false`, and nothing is changed.
   */
  stateNotMade(idempotencyKey: string, statement?: { reason: string; despiteReported?: string }): Promise<boolean>;
  /**
   * Issue #3342 — {@link stateNotMade} as a Command, for `returns` to run as a
   * child of its own, so that the statement and the settlement it takes back
   * commit together. `null` when no refund is recorded under the key.
   *
   * It also takes a refund already known not to have been made, and answers `true`:
   * the settlement may have been started again since, so the statement is kept in
   * place of an earlier one. `false` once the provider has reported a refund
   * nothing explains.
   */
  stateNotMadeCommand(idempotencyKey: string, statement?: { reason: string; despiteReported?: string }): Promise<SettlementChildCommand<boolean> | null>;
  /**
   * Issues #2903, #3342 — the operator checked with the provider that the
   * unconfirmed refund under this key was made. It then counts as issued, with
   * this reference, and `refund` answers it without asking the gateway. `false`,
   * with nothing changed, when none is recorded or it is already answered.
   *
   * With `reason` (issue #3419) the statement is kept with who and when, and is
   * taken once.
   */
  stateMade(idempotencyKey: string, made: { externalReference: string; refundedOn: string; reason?: string }): Promise<boolean>;
  /**
   * Issue #3419 — clear the reasons stated under these keys, because the data of
   * the customers they are about was erased. The outcome, who stated it, when,
   * and the provider's reference stay. Answers how many were cleared; a repeat
   * clears none. The replacement also checks that the account is anonymised.
   *
   * @deprecated since 0.119.0; use {@link PaymentStatementReasonErasurePort} instead.
   */
  eraseStatementReasons(idempotencyKeys: readonly string[]): Promise<number>;
  /**
   * Issue #3412 — the operator paid this refund by hand, so nobody pays it again:
   * one waiting to be paid by hand counts as issued, and so does one that was
   * never recorded or was not made. Asks no gateway. `false`, with nothing
   * changed, when a gateway was asked and nothing confirms its answer.
   */
  statePaidByHand(input: PaymentRefundInput): Promise<boolean>;
}

/**
 * What `payments` recorded of one gateway refund (issue #2903). `pending`: the
 * gateway was asked and nothing confirms its answer, so the money may have
 * moved. `failed`: it is confirmed that none did.
 */
export interface PaymentRefundRecordView {
  /** A two-place decimal string, as stored. */
  amount: string;
  currency: string;
  /**
   * `issued` also when the provider has reported it since, through the payment's
   * refunded amount, and that report can be no other refund's.
   */
  state: 'pending' | 'issued' | 'pending_manual' | 'failed';
  /**
   * What the provider has reported as refunded that no other refund of the
   * platform explains; `0.00` when nothing. More than that on a `pending` refund:
   * it may have been made, in whole or in part.
   */
  reported: string;
  /**
   * Another refund of the payment is recorded as made on an operator's word
   * alone. The provider's report of either reads as the other's, so `reported`
   * says nothing about this one.
   */
  otherStatedMade: boolean;
  /** Issue #3419 — when the gateway was first asked, ISO-8601. Absent from an older implementation. */
  askedAt?: string;
  /**
   * Issue #3342 — an operator stated that the refund was not made, and the
   * provider has reported one since that no other refund explains: `state` is
   * `pending` again, never `issued`, and `reported` is what came since.
   */
  reportedAfterStatement?: true;
  /**
   * Issue #3342 — on an `issued` refund: the provider has reported more refunded
   * on its payment (`refunded`) than the refunds known on the platform and what
   * was reported before this one was asked for (`accounted`). The money may have
   * gone out twice.
   */
  excess?: { refunded: number; accounted: number };
  /** Issue #3419 — on a `pending` refund: see {@link reportedOnOtherPaymentsSchema}. Absent: nothing. */
  reportedOnOtherPayments?: Array<{ amount: number; currency: string }>;
  /**
   * Issue #3419 — what an operator stated with a reason, once the case had ended.
   * For administrators only. `reason` is `null` once it was erased.
   */
  statement?: { by: string | null; at: string; reason: string | null; externalReference?: string; refundedOn?: string };
}

/**
 * Container name: `paymentRefundRecordReadPort`. Owner: `payments`.
 *
 * What became of a refund asked of `paymentRefundPort` under a key, so a
 * settlement left unfinished can tell whether its money moved (issue #2903).
 *
 * `null` means no record, never "no refund": an order paid offline (bank
 * transfer, cash on delivery), and a gateway order with no paid payment,
 * record none, and their refund is answered without one.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError`. A reader that may degrade decides presence first.
 */
export interface PaymentRefundRecordReadPort {
  /** The record under the key a refund was asked with; a return settlement's is its case id. */
  findByIdempotencyKey(idempotencyKey: string): Promise<PaymentRefundRecordView | null>;
}

/**
 * Container name: `withdrawalFunctionReadPort`. Owner: `returns`.
 *
 * Where a consumer withdraws from the contract of an order (issue #905): the address of the form for
 * that order in the store of its channel, for a message to the buyer. `null` when the order was not
 * a consumer's, or the channel has no address.
 *
 * **Owner off:** the seam fails closed. A reader that may degrade decides presence first: without
 * `returns` there is no such form.
 */
export interface WithdrawalFunctionReadPort {
  addressForOrder(orderId: string, language: string): Promise<string | null>;
}

/**
 * Container name: `paymentRefundRouteReadPort`. Owner: `payments`.
 *
 * How an order's payment can be given back (issue #905), so a consumer's withdrawal asks for an
 * account number and a consent only where they are of use: `same_means` — the way it came, with
 * nothing asked of the customer; `bank_transfer` — it came by transfer, so only the account number
 * is missing; `other_means` — it cannot go back that way: cash on delivery, a gateway without
 * refunds, or an order that `payments` knows nothing of.
 *
 * **Owner off:** the seam fails closed. A reader that may degrade decides presence first.
 */
export interface PaymentRefundRouteReadPort {
  findByOrderId(orderId: string): Promise<PaymentRefundRoute>;
}

/** @extensible unknown values: treat one as `other_means`. */
export type PaymentRefundRoute = 'same_means' | 'bank_transfer' | 'other_means';

/**
 * One money-moving resolution a settled return case recorded for an order
 * (issue #428): a refund (`resolutionType: 'refund'`) or a credit-limit top-up
 * (`'credit'`), its two-place amount, and whether it was issued.
 */
export interface OrderReturnRefund {
  resolutionType: 'refund' | 'credit';
  /** A two-place decimal string, as stored. */
  amount: string;
  settlementState: 'issued' | 'pending_manual' | 'failed';
  /**
   * Issue #3757 — the part of `amount` that was not paid out, because the order had no recorded
   * payment: what the customer has to pay for the order is lower by it. A two-place decimal string.
   * Absent: none.
   */
  amountDueLowered?: string;
  /**
   * Issue #3764 — the part of `amount` that lowered what was still owed for the order on a credit
   * limit, and so was never received or given back. A two-place decimal string. Absent: none.
   */
  creditDebtLowered?: string;
  /**
   * Issues #3765, #3819 — a person sends this money, so no payment of the order holds it as refunded:
   * `due` until an operator confirms that it went out, then `paid_out`.
   * Absent: a gateway or a credit limit took it, or it was settled before this was recorded.
   */
  payout?: 'due' | 'paid_out';
  /**
   * Issue #2754 — the refund of a complaint settled before the order's first
   * VAT invoice, whose correction waits for that invoice (`awaiting_invoice`,
   * or the `not_due` 0.115.0 recorded for it). The correction
   * issued after it accounts for this refund, so the invoice does not count it
   * as refunded. Absent: `false`.
   *
   * Issue #2787 — a return's refund too: `awaiting_invoice` of either kind,
   * and, while the order has no VAT invoice yet, the `not_due` or
   * `not_requested` a return (or the `not_requested` a complaint) recorded
   * before 0.117.0, which are corrected after the invoice as well.
   */
  awaitingCorrection?: boolean;
  /**
   * Issue #2787 (PR 3, coordinator's ruling Q-2) — what the case withheld as
   * damages, gross, as a two-place decimal string: set off against the refund
   * and documented by a debit note, never by a VAT document. The buyer paid it
   * and did not get it back, but it is not paid toward the order's VAT
   * documents: the correction credits the goods in full and the note settles
   * the damages. A reader stating what was paid for the VAT documents takes it
   * off. Absent: none.
   */
  damages?: string;
}

/**
 * What settled returns gave back outside `payments`. A refund that a person sends counts once an
 * operator confirmed that it went out, whatever the order's method (issue #3819). Any other counts
 * when it was issued: a credit-limit top-up, and a money refund of an order whose method is not a
 * gateway. A gateway order's own refund is already on its payment. The invoice and the figures of
 * the *refunded* mark (issue #2904) count the same refunds by this one rule, together with
 * {@link refundedThroughPayments}.
 * What only lowered the amount to pay or a debt was never given back (issues #3757, #3764).
 */
export function refundsOutsidePayments(
  refunds: readonly Pick<OrderReturnRefund, 'resolutionType' | 'amount' | 'settlementState' | 'amountDueLowered' | 'creditDebtLowered' | 'payout'>[],
  paymentKind: string | null,
): string {
  return moneySum(
    refunds
      .filter((refund) =>
        refund.payout
          ? refund.payout === 'paid_out'
          : refund.settlementState === 'issued' && (refund.resolutionType === 'credit' || paymentKind !== 'gateway'),
      )
      .map(amountGivenBack),
  );
}

/**
 * What `payments` recorded as refunded, without the refunds that a person paid out by hand and the
 * provider reported as well (issue #3819): {@link refundsOutsidePayments} counts those.
 * `reportedOfPaidByHand` is the sum of the payments' field of that name.
 */
export function refundedThroughPayments(
  refunded: string,
  reportedOfPaidByHand: string,
  refunds: readonly Pick<OrderReturnRefund, 'resolutionType' | 'amount' | 'amountDueLowered' | 'creditDebtLowered' | 'payout'>[],
): string {
  // A confirmation that was taken back counts nowhere else, so the provider's report stands for it.
  const byHand = moneySum(refunds.filter((refund) => refund.resolutionType === 'refund' && refund.payout === 'paid_out').map(amountGivenBack));
  return moneyDifference(refunded, compareDecimals(byHand, reportedOfPaidByHand) < 0 ? byHand : reportedOfPaidByHand);
}

/** What a settled return lowered instead of giving it back: the amount to pay (issue #3757) or a debt on a credit limit (issue #3764). */
export function amountLowered(refund: Pick<OrderReturnRefund, 'amountDueLowered' | 'creditDebtLowered'>): string {
  return moneySum([refund.amountDueLowered ?? '0.00', refund.creditDebtLowered ?? '0.00']);
}

/** The rest of {@link amountLowered}: what is paid out, or raises a credit limit. */
export function amountGivenBack(refund: Pick<OrderReturnRefund, 'amount' | 'amountDueLowered' | 'creditDebtLowered'>): string {
  return moneyDifference(refund.amount, amountLowered(refund));
}

/**
 * Issue #3757 — an order's total less what its settled returns lowered the amount to pay or its debt by,
 * never below 0. An order marked as paid with no captured payment received this much.
 */
export function totalLessLowered(
  total: string | number,
  refunds: readonly Pick<OrderReturnRefund, 'amountDueLowered' | 'creditDebtLowered'>[],
): string {
  const left = moneyDifference(total, moneySum(refunds.map(amountLowered)));
  return compareDecimals(left, 0) > 0 ? left : '0.00';
}

/**
 * How much of one order line came back (issue #435): the quantity, summed over
 * the order's settled `return`-kind cases resolved with a refund or a credit —
 * whether or not the money has been paid out. A replacement, a repair and a
 * complaint are not counted: the goods were not given up for money.
 */
export interface OrderReturnedQuantity {
  orderItemId: string;
  /** A whole number of units, greater than 0. */
  quantity: number;
  /**
   * The part of the order-level discount those cases carried back for the
   * line, as recorded at settlement — each case line's whole default discount:
   * the goods left, and their share of the discount with them, whatever was
   * refunded for them (issue #854) — summed, as a two-place decimal string
   * (`'0.00'` without a discount). An invoice issued afterwards takes it off
   * its discount line, so the line carries only the kept goods' share.
   */
  discount: string;
  /**
   * The default refund of the line in those cases, gross and before anything
   * was withheld (issue #3406), summed, as a two-place decimal string. A document
   * of the kept goods charges at a VAT rate what was paid there less it, so it
   * equals the money kept to the grosz. Absent: the document computes from the
   * kept quantities alone, which can be 0.01 more.
   */
  refund?: string;
  /**
   * What those cases withheld for the line (issue #854, owner ruling of
   * 2026-11-07: the amount withheld on a return is part of the goods' price, at
   * the goods' VAT rate) — per case line, its stored default refund less what
   * was approved, never below 0; summed, as a two-place gross decimal string. The default is already net of
   * the line's discount share, so this carries no discount. An invoice issued
   * afterwards charges it at the line's VAT rate. Absent or `'0.00'` when
   * nothing was withheld.
   *
   * Issue #2787 (PR 3) — fees only, from 0.117.0: an amount the operator
   * declared as damages is outside VAT, set off against the refund and
   * documented by a debit note, so it is not counted here. A line settled
   * before 0.117.0 declared no kind, and its withheld amount is a fee.
   */
  retained?: string;
  /**
   * Issue #2787 — `true` on a row that counts only cases the operator marked
   * *Parcel refused — never delivered*: those goods never reached the buyer, so
   * the first VAT invoice leaves them off and no correction follows it. Such
   * quantities are reported in a row of their own, so a line may appear twice,
   * once with the flag and once without. Absent: delivered goods given back,
   * which a VAT invoice keeps at full value and a correction credits.
   */
  deliveryRefused?: true;
}

/**
 * The key of the transaction-scoped advisory lock (`pg_advisory_xact_lock(hashtext(key))`)
 * that serialises the writes about one order's returns. Owner: `returns`.
 *
 * `returns` takes it to create a case and to settle one; `invoices` takes it to
 * issue an invoice (review of PR #865, F3), so an invoice is never issued from
 * a case a settlement has moved money for but not yet recorded as resolved —
 * it waits, and then lists only the kept lines.
 *
 * One order has one key, whatever letter case its id arrived in: PostgreSQL
 * reads both spellings as the same order, so both have to wait for each other.
 */
export function returnCaseOrderLockKey(orderId: string): string {
  return `return_cases:${orderId.toLowerCase()}`;
}

/**
 * Container name: `returnRefundReadPort`. Owner: `returns`.
 *
 * What the order's settled return cases refunded, so a reader that states what
 * was paid for an order — the invoice — can count a refund that never passed
 * through `payments`: a manual bank transfer for an order paid offline, or a
 * credit-limit top-up. A gateway order's refunds also appear here, and the
 * reader is the one that knows `payments` reports those (issue #428).
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError`. A reader that may degrade decides presence first.
 */
export interface ReturnRefundReadPort {
  listForOrder(orderId: string): Promise<OrderReturnRefund[]>;
  /**
   * The quantity of each order line that came back, one entry per line with
   * any (issue #435), so an invoice issued after a return — when there is no
   * invoice to correct yet — lists only what the buyer kept.
   *
   * Issue #2787 — one entry per line and per refusal: what cases marked
   * *Parcel refused — never delivered* gave back is a row of its own, flagged
   * `deliveryRefused`, so a VAT invoice leaves those goods off and keeps the
   * rest at full value. A reader summing per line still gets the total.
   */
  listReturnedQuantities(orderId: string): Promise<OrderReturnedQuantity[]>;
  /**
   * What the order's settled `return` cases refunded of its delivery cost and
   * of its payment surcharge (issue #876), over the same cases as
   * {@link listReturnedQuantities}, so an invoice issued afterwards charges
   * only what is left of each.
   */
  listRefundedCharges(orderId: string): Promise<OrderRefundedCharges>;
  /**
   * The complaint money of each order line, one entry per line with any
   * (issue #1364), so a proforma issued afterwards shows it as a price
   * reduction of the goods the buyer keeps, at the line's VAT rate. A VAT
   * invoice does not: it is issued at full value and the complaint is
   * corrected after it (issue #2754). It counts the order's `complaint` cases
   * settled with a refund or a credit, whether or not the money has been paid
   * out yet: an unsettled, rejected, cancelled, replaced or repaired complaint
   * counts nothing, and a return never. Per line, the sum of those cases' line
   * approved amounts: the set and the amounts the default refund counts
   * against the line. A complaint carries no discount.
   */
  listPriceReductions(orderId: string): Promise<OrderPriceReduction[]>;
}

/**
 * Container name: `returnCaseCommandPort`. Owner: `returns`.
 *
 * The return case aggregate's write port (`specs/186-aggregate-ports/`,
 * D-293.1): each method runs this module's own Command, with its audit-log
 * entry, per case it writes, the one the admin route for the same operation
 * runs, with the ambient actor. **No permission is checked** — the caller is the gate; never
 * resolve it for a customer-facing route. Call it after your own commit: each
 * Command opens its own transaction.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError`. A caller that may degrade decides presence first.
 */
export interface ReturnCaseCommandPort {
  /**
   * Issue #2754 — issue the corrections the order's settled complaints still
   * wait for: a complaint settled with money before the order's first VAT
   * invoice (`awaiting_invoice`, or `not_due` as 0.115.0 recorded it), and one
   * whose correction failed after it.
   *
   * Issue #2787 — returns too, one correction per return case: a return settled
   * with money before the first VAT invoice (`awaiting_invoice`, or the
   * `not_due` / `not_requested` recorded before 0.117.0) and one whose
   * correction failed. A line returned in full before the invoice gets one
   * correction carrying the complaint money on it as well; such a complaint
   * gets no document of its own and is recorded `issued` with that document's
   * id. Documents are issued in the order the refunds were recorded. Each goes through
   * `correctiveInvoicePort.createCorrection`, with the input the settlement
   * builds, and its outcome is recorded on the refund by the Command
   * `return_case.corrective_invoice.record` — `issued`, or `failed` with the
   * refusal's code. A correction is keyed by its case, so a retry never issues
   * a second one. Takes no lock: the caller holds the order's returns lock.
   * Resolves whatever one case's correction does: any failure of a case — the
   * refusal, its lines unreadable, its outcome not recorded — is that case's
   * entry in `failed`; only a `ModuleDisabledError` is thrown.
   */
  issuePendingCorrectiveInvoices(orderId: string, options?: AggregateCommandOptions): Promise<PendingCorrectiveInvoices>;
}

/** One stored file, by the backend that holds it and its locator there. */
export interface StoredFileRef {
  readonly backend: string;
  readonly locator: string;
}

/** What {@link ReturnStoredFilePort.removeStoredFiles} did. */
export interface StoredFileRemoval {
  /** How many files are gone; one that was gone already counts. */
  readonly removed: number;
  /** The files still in storage, each with the reason in English. */
  readonly kept: readonly (StoredFileRef & { readonly reason: string })[];
}

/**
 * Container name: `returnStoredFilePort`. Owner: `returns`.
 *
 * Issue #2700 — removes the files of return-case attachments whose rows are
 * already gone. The demo reset deletes those rows in its own transaction, where
 * object storage cannot be reached, and calls this after the commit.
 *
 * It removes only this module's files (`returns/…`) and none that an attachment
 * row still names. A file it could not remove is an entry in `kept`, never a
 * throw, and does not stop the others. **No permission is checked**: the caller
 * is the gate, and runs in the system scope; never resolve it for a request.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError`. It throws the same when the media library, whose
 * storage holds the files, is off.
 */
export interface ReturnStoredFilePort {
  removeStoredFiles(files: readonly StoredFileRef[]): Promise<StoredFileRemoval>;
}

/** What {@link ReturnCaseCommandPort.issuePendingCorrectiveInvoices} did (issue #2754). */
export interface PendingCorrectiveInvoices {
  issued: Array<{ returnCaseId: string; invoiceId: string; number: string }>;
  /** `code` is the refusal's error code, `INTERNAL` for anything else. */
  failed: Array<{ returnCaseId: string; code: string }>;
}

/** One order line's complaint money (issue #1364). */
export interface OrderPriceReduction {
  orderItemId: string;
  /** The gross refunded or credited for the line, as a two-place decimal string, greater than 0. */
  gross: string;
}

/** What settled returns refunded of an order's charges (issue #876): two-place decimal strings, `0.00` for none. */
export interface OrderRefundedCharges {
  delivery: string;
  surcharge: string;
  /**
   * Issue #2787 — the part of `delivery` and `surcharge` refunded by cases
   * marked *Parcel refused — never delivered*, included in both. A VAT invoice
   * leaves only this part off its charges. Absent: no such case counts.
   */
  deliveryRefused?: { delivery: string; surcharge: string };
}

// --- the other three consumer-declared seams ---------------------------------
//
// The same move as `PaymentRefundPort` above, and for the same reason: this
// module states what it needs of a settlement and three other modules
// implement it. Publishing them keeps that direction (R-03) — a consumer
// declaring its own requirement is the shape feature 075 wants, and the only
// thing wrong with it was that the declaration lived in a module directory
// three other modules had to import from.

/** A settled return, as `credit_limits` needs it. */
export interface CreditTopupInput {
  organizationId: string;
  amount: number;
  currency: string;
  returnCaseId: string;
  /**
   * The returned order while it is still owed on a credit limit
   * (`OrderReturnContext.owedOnCreditLimit`), else `null` (issue #3377). What is
   * owed for it goes down before anything else happens with the amount. Left
   * out, nothing is lowered.
   */
  owedOrderId?: string | null;
}

/**
 * A "credit toward future orders" resolution first lowers what the organisation
 * still owes for the order, and raises its credit limit by the rest.
 *
 * `applied: false` when a rest is left and the organisation holds no limit — a
 * declared outcome, not a failure, so the settlement records the answer rather
 * than a caller inventing one from a caught error.
 */
export interface CreditTopupResult {
  applied: boolean;
  /** The part that lowered the debt: a two-place decimal string. */
  lowered: string;
  availableAmountAfter?: number;
}

/** What a refunded return did to the debt of its order (issue #3377). Two-place decimal strings. */
export interface LowerDebtResult {
  /** Taken off what is owed: nobody pays it out. */
  lowered: string;
  /** What the customer had paid of the amount, and is still to get back. */
  remainder: string;
  /**
   * Issue #3395 — `remainder` is not the one the caller expected, so nothing was
   * changed: both amounts say what the call would have done now.
   */
  unexpected?: true;
}

/**
 * Container name: `creditTopupPort`. Owner: `credit_limits`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `credit_limits` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CreditTopupPort {
  creditFromReturn(input: CreditTopupInput): Promise<CreditTopupResult>;
  /**
   * Issue #3377 — a return refunded to the credit limit the order was bought on.
   * Once per return case: a repeat answers what the first call did.
   *
   * `expectedRemainder` (issue #3395) — what the operator confirmed is left to
   * pay out. The order may have been paid for since: with another remainder now,
   * nothing is changed and the answer says `unexpected`. Two-place decimal string.
   */
  lowerDebtFromReturn(input: CreditTopupInput & { expectedRemainder?: string }): Promise<LowerDebtResult>;
  /**
   * Issue #3395 — takes back what {@link lowerDebtFromReturn} did for the case,
   * whose rest was certainly not paid out, so that it can be settled another way.
   * The debt is owed again, unless the order was paid for since
   * (`owedOrderId: null`). Does nothing for a case that lowered none.
   */
  restoreDebtFromReturn(input: Pick<CreditTopupInput, 'organizationId' | 'returnCaseId' | 'owedOrderId'>): Promise<void>;
  /** Issue #3342 — {@link restoreDebtFromReturn} as a Command, to run as a child through `ctx.run`. */
  restoreDebtFromReturnCommand(input: Pick<CreditTopupInput, 'organizationId' | 'returnCaseId' | 'owedOrderId'>): SettlementChildCommand<void>;
}

/** A return case whose settlement was decided and not finished (issue #2903). */
export interface UnfinishedSettlement {
  returnCaseId: string;
  /** The case's readable reference: its RMA number once it has one. */
  reference: string;
}

/**
 * Container name: `unfinishedSettlementReadPort`. Owner: `returns`.
 *
 * Whether a settlement of the order was started and not finished (issue
 * #2903). Its money may have moved, so nothing that depends on what the order
 * refunded — its first VAT invoice above all — can be right until it is.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError`. A reader that may degrade decides presence first.
 */
export interface UnfinishedSettlementReadPort {
  findForOrder(orderId: string): Promise<UnfinishedSettlement | null>;
}

/** What a return case's settlement did to the credit of the Organization (issue #2903). */
export interface ReturnCreditTopup {
  /** What the return was settled at: a two-place decimal string, as stored. */
  amount: string;
  currency: string;
  /** Issue #3377 — whether the return was settled as credit or as a refund. */
  resolution: 'credit' | 'refund';
  /** Issue #3377 — the part of `amount` that lowered what is owed for the order. */
  reservationLowered: string;
}

/**
 * Container name: `creditTopupReadPort`. Owner: `credit_limits`.
 *
 * What `creditTopupPort` already did for a return case, so a settlement
 * left unfinished can tell (issue #2903). It answers whichever Organization
 * was credited — a related payer's too, which the reader may not reach — and
 * so names none. The caller has judged the case itself.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError`. A reader that may degrade decides presence first.
 */
export interface CreditTopupReadPort {
  /** `null`: the case neither lowered a debt nor raised a limit. */
  findForReturnCase(returnCaseId: string): Promise<ReturnCreditTopup | null>;
  /** Issue #3395 — what is still owed for the order on a credit limit, a two-place decimal string; `null`: nothing. */
  owedForOrder(orderId: string): Promise<{ amount: string; currency: string } | null>;
}

export interface OrderReturnContextLine {
  orderItemId: string;
  productId: string;
  name: string;
  purchasedQty: number;
  /** The line's stored gross over its quantity, at four places — informational. */
  paidUnitAmount: number;
  /**
   * The line's gross as the order stored it (`lineTotal`), never recomputed
   * (issue #417): what an order placed before 0.108.0 charged for the line, and
   * the line's own rounding of its gross for one placed after.
   */
  paidLineAmount: number;
  /** The line's net unit price, as stored (a two-place decimal string). */
  unitNetPrice: string;
  /** The line's VAT rate as a fraction, as stored (`0.2300`). */
  taxRate: string;
  /**
   * Issue #3406 — what the order's discount took off this line, gross, as
   * stored (two places). Absent or zero on every line of an order placed before
   * the discount was on its lines: which lines it came from is not on record.
   */
  discountAmount?: string;
  /**
   * Feature 155 (FR-016a) — the product's returnable flag recorded when the order was placed.
   * `null`: the order was placed before the flag was recorded. `orders` reports the fact; the
   * policy for `null` (returnable, FR-025) is `returns`'.
   */
  returnableAtPurchase: boolean | null;
}

export interface OrderReturnContext {
  salesChannelId: string;
  customerAccountId: string;
  organizationId: string | null;
  /**
   * `specs/182-related-payers/` (RP-7, FR-082) — the Organization that paid for
   * and was invoiced for the order, `null` when the buyer paid. A refund that
   * releases or tops up credit does so for `payerOrganizationId ?? organizationId`.
   */
  payerOrganizationId: string | null;
  currency: string;
  /** When the order entered its fulfilment-completing status; null if it has not. */
  completingStatusEnteredAt: Date | null;
  /**
   * Issue #905 — nobody at the shop has worked on the order: it is in the initial status, or only
   * its payment has moved it. Left out, or `false`: somebody has, or it is not known.
   */
  notStartedByShop?: boolean;
  /**
   * When the order was placed (`specs/177-tax-id-scope/`, FR-040): an
   * organization converted from personal to company keeps a consumer's
   * withdrawal right for an order placed before its `convertedToCompanyAt`.
   */
  placedAt: Date;
  /**
   * Issue #905 — what the order recorded of its buyer when it was placed, so whether they were a
   * consumer does not change with the account later: whether the Organization was a personal one,
   * and whether the billing data held a tax ID, with that tax ID while the order still has it.
   * `null`, or left out, on an order placed before it was recorded.
   */
  buyerAtPlacement?: { personalAccount: boolean; taxIdGiven: boolean; taxId: string | null } | null;
  /**
   * The payment method the order was paid with (issue #905): a consumer's
   * withdrawal is refunded by the same means of payment unless they agree
   * otherwise, so the settlement proposes it.
   */
  paymentMethodId: string | null;
  /**
   * Issue #3859 — the kind of that method when the order was placed, as the order stored it: `gateway`,
   * `bank_transfer`, `credit_limit` and so on. `null`, or left out: it is not known.
   */
  paymentMethodKind?: string | null;
  /**
   * Issue #3377 — bought on a credit limit and not marked as paid: the
   * Organization still owes for the order, so a return lowers that debt first.
   */
  owedOnCreditLimit: boolean;
  /**
   * Issue #3757 — whether the order's payment is recorded. `false` while it is *awaiting payment* or
   * *failed*: a refund then pays nothing out unless the operator states that the money did arrive.
   * Left out: it is recorded. Read after `owedOnCreditLimit`, which goes first.
   */
  paymentRecorded?: boolean;
  /** Issue #3765 — with `paymentRecorded: false`: money a provider reported that matched no amount due. */
  unmatchedPayments?: UnmatchedPayment[];
  /**
   * The VAT method the order was placed under (issue #417): `per_rate` — VAT
   * per rate on the sum of the nets — from 0.108.0; `null` before, when the
   * stored totals followed the rule of their day. Decides how a return groups
   * what was paid. An order whose delivery and payment surcharge carry VAT
   * (issue #904) is `per_rate` too; `chargeLines` tells it apart.
   */
  vatMethod: 'per_rate' | null;
  /**
   * Issue #904 — how the delivery and the surcharge split over the VAT rates, as
   * placement stored it: the charges are part of their rate's VAT, so what a
   * rate's goods are worth is read beside them. `null` on an order whose charges
   * carry no VAT.
   */
  chargeLines: OrderChargeLine[] | null;
  /**
   * What the order charged for its products, as stored (two places): the total
   * less the delivery and the payment surcharge, which are not products, after
   * the discount.
   */
  productsPaidTotal: string;
  /**
   * The whole discount, gross, as stored (two places). Where the lines carry it
   * (`discountAmount`), a return takes back its own lines' part; on an order
   * placed before, a part of this amount by value.
   */
  discountTotal: string;
  /**
   * Issue #876 — the order's delivery cost, as stored (two places): a
   * consumer's withdrawal from the whole sale refunds it.
   */
  deliveryTotal: string;
  /** Issue #876 — the payment surcharge captured at placement, as stored (two places; `0.00` without one). */
  paymentSurcharge: string;
  lines: OrderReturnContextLine[];
}

/**
 * Container name: `orderReturnContextPort`. Owner: `orders`.
 *
 * The order facts a return needs — paid-per-line amounts, the
 * fulfilment-completing timestamp, channel, customer, organisation — without
 * `returns` reading the orders tables (Principle I).
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `orders` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface OrderReturnContextPort {
  getReturnContext(orderId: string): Promise<OrderReturnContext | null>;
  /**
   * Issue #3889 — of `orderIds`, those with no recorded payment that no credit limit stands for:
   * `paymentRecorded: false` without `owedOnCreditLimit`. One read for a whole list; an id that names
   * no order is left out.
   */
  ordersWithoutPayment(orderIds: readonly string[]): Promise<ReadonlySet<string>>;
}

/**
 * What a corrective-invoice line documents (issue #885). `returned_goods`: the
 * units came back and are credited. `price_reduction`: a complaint settled with
 * money (art. 106j ust. 1 pkt 2 of the Polish VAT Act), so the buyer keeps the
 * goods and only their price is reduced.
 */
export const CORRECTION_LINE_BASES = ['returned_goods', 'price_reduction'] as const;
export type CorrectionLineBasis = (typeof CORRECTION_LINE_BASES)[number];

export interface CorrectiveInvoiceLine {
  /**
   * The order item this line credits. It is the link back to the line of the
   * original invoice being corrected: issuance snapshots `orderItemId` on every
   * product line, and a return-case item carries the same order item, so the
   * corrected line's VAT rate can be mirrored rather than assumed (issue #131).
   */
  orderItemId: string;
  productName: string;
  quantity: number;
  /** Credited amount for this line, gross (as paid, including its tax). */
  amount: number;
  /**
   * The part of the order-level discount `amount` carries (issue #417). The
   * invoice charged the goods in full and the discount on a 0 % line, so the
   * correction credits the goods at `amount + discount` and the discount back on
   * a 0 % line; it still totals `amount`. Absent: no discount.
   */
  discount?: number;
  /**
   * What the line documents (issue #885). `returned_goods` (the default when
   * absent): `quantity` units came back and are credited. `price_reduction`: a
   * complaint settled with money, art. 106j ust. 1 pkt 2. The buyer keeps the
   * goods, the line is credited at `amount` as gross at the line's rate, with no
   * discount (one is refused), and `quantity` (the units complained about) is not
   * credited. The document stores quantity 0.
   */
  basis?: CorrectionLineBasis;
  /**
   * Issue #2787 (Q-B) — the complaints settled before the first VAT invoice
   * whose money this `returned_goods` line also credits: the line came back in
   * full after them, so one correction takes it to zero (or to the fee). Used
   * only for the line's name; `amount` already includes their money.
   */
  includedComplaints?: CorrectionIncludedComplaint[];
  /**
   * Issue #2787 — the amount withheld from the refund of this `returned_goods`
   * line, gross, which stays on the invoice as a fee included in the sale. Used
   * only for the line's name: it is never credited and never validated against
   * `amount`.
   */
  fee?: CorrectionLineFee;
}

/** Issue #2787 — a complaint a returned line folds in, as its name states it. */
export interface CorrectionIncludedComplaint {
  /** The complaint's RMA number. Absent: the name states only the day. */
  caseReference?: string;
  /** The day the complaint was agreed (`YYYY-MM-DD`), used only for the name. */
  agreedOn: string;
}

/** Issue #2787 — the fee withheld on a returned line, as its name states it. */
export interface CorrectionLineFee {
  /** Gross, in the correction's currency. Never credited. */
  amount: number;
  /**
   * Why it was withheld. Absent: the generic return-related fee wording.
   * Issue #2787 — names the line only: the correction's document-level
   * reason, and `invoice.corrected.v1`, state the generic wording.
   */
  reason?: string;
}

export interface CorrectiveInvoiceInput {
  orderId: string;
  lines: CorrectiveInvoiceLine[];
  /** Credited total, gross. */
  total: number;
  currency: string;
  /**
   * The caller's key for this correction — the return case id (D-91).
   *
   * A settlement attempts every external effect **before** it writes any state,
   * so a refusal from a later step leaves a retryable case behind and the retry
   * asks for the same correction again. With a key, the second call returns the
   * document the first one issued; without it, the order carries two corrections
   * for one return.
   *
   * It keys the **return case**, not the order: a second partial return against
   * the same order is a different case and legitimately gets its own correction.
   * Omitted, no deduplication is attempted and every call issues a document.
   */
  idempotencyKey?: string;
  /**
   * The case's RMA number, for the label of a price-reduction line (issue #885).
   * Absent: the label names no case.
   */
  caseReference?: string;
  /**
   * Issue #2754 — the date the price reduction was agreed (`YYYY-MM-DD`): the
   * day the complaint was settled. A price-reduction line's label names it.
   * Absent: the label names no date.
   */
  reductionAgreedOn?: string;
  /**
   * Issue #2787 — the day the return was settled (`YYYY-MM-DD`, in the shop's
   * time zone). Used only for the name of a `returned_goods` line, which then
   * states the return and that day. Absent: the line carries the bare product
   * name.
   */
  returnedOn?: string;
  /**
   * Issue #2787 — the return's parcel was refused and never delivered: a
   * `returned_goods` line is named as a refused delivery (the
   * `lines.deliveryRefused` key), with the return and `returnedOn`. Used only
   * for the name.
   * Absent: goods delivered and given back.
   */
  deliveryRefused?: true;
  /**
   * Issue #876 — the order's charges this correction credits, gross: a
   * consumer's withdrawal from the whole sale refunds the delivery and the
   * payment surcharge. Each is credited at the rate of the invoice line that
   * charged it, and never above what that line still charges. `total`
   * includes them. Absent or 0: a return correction credits goods only.
   */
  charges?: { delivery?: number; surcharge?: number };
}

/** A correction was issued: the document that credits the original invoice. */
export interface CorrectiveInvoiceIssued {
  issued: true;
  invoiceId: string;
  number: string;
  status: 'pending' | 'ready' | 'cancelled';
}

/**
 * No correction was due, with the reason (issue #135).
 *
 * The settlement caller cannot know whether the order was ever invoiced — the
 * invoices module can, and answers here. `order_not_invoiced` is the only
 * reason today: with no original there is no VAT document to correct, so a
 * correction would be a number, a zero rate and an empty seller/buyer snapshot
 * standing in for a document that never existed.
 */
export interface CorrectiveInvoiceNotDue {
  issued: false;
  reason: 'order_not_invoiced';
}

export type CorrectiveInvoiceResult = CorrectiveInvoiceIssued | CorrectiveInvoiceNotDue;

/**
 * Container name: `correctiveInvoicePort`. Owner: `invoices`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `invoices` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CorrectiveInvoicePort {
  createCorrection(input: CorrectiveInvoiceInput): Promise<CorrectiveInvoiceResult>;
  /**
   * Refuse, writing nothing, what `createCorrection` would refuse for the same
   * input (issue #417): a settlement asks before it moves any money, so a
   * correction that cannot be made never follows a refund that was made.
   */
  validateCorrection(input: CorrectiveInvoiceInput): Promise<void>;
}

/** One line of an issued correction (issue #2903). */
export interface IssuedCorrectionLine {
  kind: 'goods' | 'delivery' | 'payment_surcharge' | 'discount';
  /** The order line credited; `null` on any line but `goods`. */
  orderItemId: string | null;
  /** The units credited; 0 on a price reduction. */
  quantity: number;
  /** The gross credited, as a two-place decimal string; negative on a `discount` line. */
  gross: string;
}

/** A corrective invoice as it was issued (issue #2903). */
export interface IssuedCorrection {
  invoiceId: string;
  number: string;
  currency: string;
  /** The gross credited, as a two-place decimal string. */
  total: string;
  issuedAt: Date;
  /** In the document's order. */
  lines: IssuedCorrectionLine[];
}

/**
 * Container name: `issuedCorrectionReadPort`. Owner: `invoices`.
 *
 * What the correction issued under a key credits, line by line, so a
 * settlement left unfinished is finished with the document's own figures
 * (issue #2903).
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError`. A reader that may degrade decides presence first.
 */
export interface IssuedCorrectionReadPort {
  /** The key `correctiveInvoicePort.createCorrection` was called with; a return settlement's is its case id. */
  findByIdempotencyKey(idempotencyKey: string): Promise<IssuedCorrection | null>;
}
