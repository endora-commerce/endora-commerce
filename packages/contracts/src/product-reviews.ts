import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import {
  communicationConsentSourceSchema,
  communicationConsentTextHashSchema,
  communicationConsentWordingSchema,
} from './communication-consents.js';
import type { TranslationLanguage } from './platform-language.js';

/**
 * Product reviews (`specs/215-product-reviews/`): the vocabularies, the setting codes and the
 * domain events of the module `product_reviews`.
 *
 * Every vocabulary here is a closed set the module's tables check as well
 * (`data-model.md` §1–§2), so a value is added in both places or in neither.
 */

export const PRODUCT_REVIEWS_SETTING_CODES = {
  /** The operator's activation control. Off on a fresh install. */
  ENABLED: 'product_reviews.enabled',
  /** Per channel: whether the channel offers reviews at all (FR-003). */
  CHANNEL_ENABLED: 'product_reviews.channel_enabled',
  /** Per channel: `signed_in` or `verified_buyers` (FR-003, FR-013). */
  SUBMISSION_POLICY: 'product_reviews.submission_policy',
  /** Per channel: `manual`, `auto_approve_verified` or `auto_approve_all` (FR-017). */
  MODERATION_MODE: 'product_reviews.moderation_mode',
  /** Per channel: `own` or `shared` (FR-031, research R-7). */
  CHANNEL_POOL: 'product_reviews.channel_pool',
  /** Per channel: `all` or `page_language` (FR-032, research R-8). */
  LANGUAGE_DISPLAY: 'product_reviews.language_display',
  /** Per channel: reviews per page, 1–50. */
  PAGE_SIZE: 'product_reviews.page_size',
  /** Per channel: whether listing tiles show stars (FR-037). */
  LISTING_STARS: 'product_reviews.listing_stars',
  /**
   * Per channel: the operator's verification statement, `{ "<language code>": "<text>" }`; a language
   * without one shows the built-in default (FR-090, research R-27).
   */
  VERIFICATION_STATEMENT: 'product_reviews.verification_statement',
  /** Platform-wide: the terms that hold a review for manual moderation (research R-6). */
  BLOCKED_TERMS: 'product_reviews.blocked_terms',
  /** Platform-wide: whether operators are told of a review waiting for moderation (FR-025). */
  NOTIFY_PENDING: 'product_reviews.notify_pending',
  /** Per channel: whether customers who agreed are asked by e-mail to review an order (FR-060). Off by default. */
  REQUESTS_ENABLED: 'product_reviews.requests_enabled',
  /** Platform-wide: the order status that schedules the request. */
  REQUEST_TRIGGER_STATUS: 'product_reviews.request_trigger_status',
  /** Platform-wide: days from that status to the e-mail, 0–90. */
  REQUEST_DELAY_DAYS: 'product_reviews.request_delay_days',
} as const;

export const PRODUCT_REVIEW_SUBMISSION_POLICIES = ['signed_in', 'verified_buyers'] as const;
export const productReviewSubmissionPolicySchema = z.enum(PRODUCT_REVIEW_SUBMISSION_POLICIES);
export type ProductReviewSubmissionPolicy = z.infer<typeof productReviewSubmissionPolicySchema>;

/** None of them looks at the rating (FR-005, FR-094). */
export const PRODUCT_REVIEW_MODERATION_MODES = ['manual', 'auto_approve_verified', 'auto_approve_all'] as const;
export const productReviewModerationModeSchema = z.enum(PRODUCT_REVIEW_MODERATION_MODES);
export type ProductReviewModerationMode = z.infer<typeof productReviewModerationModeSchema>;

export const PRODUCT_REVIEW_CHANNEL_POOLS = ['own', 'shared'] as const;
export const productReviewChannelPoolSchema = z.enum(PRODUCT_REVIEW_CHANNEL_POOLS);
export type ProductReviewChannelPool = z.infer<typeof productReviewChannelPoolSchema>;

export const PRODUCT_REVIEW_LANGUAGE_DISPLAYS = ['all', 'page_language'] as const;
export const productReviewLanguageDisplaySchema = z.enum(PRODUCT_REVIEW_LANGUAGE_DISPLAYS);
export type ProductReviewLanguageDisplay = z.infer<typeof productReviewLanguageDisplaySchema>;

export const PRODUCT_REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const productReviewStatusSchema = z.enum(PRODUCT_REVIEW_STATUSES);
export type ProductReviewStatus = z.infer<typeof productReviewStatusSchema>;

/** Why an operator rejected a review. None of them names the rating (FR-094). */
export const PRODUCT_REVIEW_REJECTION_REASONS = [
  'spam',
  'offensive',
  'off_topic',
  'personal_data',
  'not_a_product_review',
  'other',
] as const;
export const productReviewRejectionReasonSchema = z.enum(PRODUCT_REVIEW_REJECTION_REASONS);
export type ProductReviewRejectionReason = z.infer<typeof productReviewRejectionReasonSchema>;

/** Why a shopper reported a review. */
export const PRODUCT_REVIEW_REPORT_REASONS = ['spam', 'offensive', 'off_topic', 'personal_data', 'other'] as const;
export const productReviewReportReasonSchema = z.enum(PRODUCT_REVIEW_REPORT_REASONS);
export type ProductReviewReportReason = z.infer<typeof productReviewReportReasonSchema>;

export const PRODUCT_REVIEW_REPORT_STATUSES = ['open', 'dismissed', 'closed'] as const;
export const productReviewReportStatusSchema = z.enum(PRODUCT_REVIEW_REPORT_STATUSES);
export type ProductReviewReportStatus = z.infer<typeof productReviewReportStatusSchema>;

/** Why an operator replaced a review's text. */
export const PRODUCT_REVIEW_REDACTION_REASONS = ['personal_data', 'offensive', 'other'] as const;
export const productReviewRedactionReasonSchema = z.enum(PRODUCT_REVIEW_REDACTION_REASONS);
export type ProductReviewRedactionReason = z.infer<typeof productReviewRedactionReasonSchema>;

/** Where a review came from: written on the storefront, or brought in by an import. */
export const PRODUCT_REVIEW_SOURCES = ['storefront', 'import'] as const;
export const productReviewSourceSchema = z.enum(PRODUCT_REVIEW_SOURCES);
export type ProductReviewSource = z.infer<typeof productReviewSourceSchema>;

/**
 * What a verified purchase rests on: `order`, an order of this shop; `source`, the word of the
 * system an imported review came from.
 */
export const PRODUCT_REVIEW_VERIFICATION_BASES = ['order', 'source'] as const;
export const productReviewVerificationBasisSchema = z.enum(PRODUCT_REVIEW_VERIFICATION_BASES);
export type ProductReviewVerificationBasis = z.infer<typeof productReviewVerificationBasisSchema>;

/**
 * What decides the *Verified purchase* badge, as terms (FR-012, FR-091; rulings OQ-4, OQ-7, S2):
 * `excludes`, what removes or withholds it; `keeps`, what keeps or grants it. One constant, so the
 * verification service's tests and the storefront's default statement are generated from the same
 * list, and a term added here without a behaviour or a sentence fails a test (review S1).
 */
export const PRODUCT_REVIEW_VERIFICATION_RULE = Object.freeze({
  excludes: Object.freeze(['awaiting_payment', 'payment_failed', 'cancelled', 'refunded_in_full', 'returned_in_full'] as const),
  keeps: Object.freeze(['deferred_payment', 'organisation_order', 'complaint_money_goods_kept', 'partial_return'] as const),
});
export type ProductReviewVerificationExcludedTerm = (typeof PRODUCT_REVIEW_VERIFICATION_RULE.excludes)[number];
export type ProductReviewVerificationKeptTerm = (typeof PRODUCT_REVIEW_VERIFICATION_RULE.keeps)[number];

// --- Storefront API (contracts/storefront-api.md §1–§2) --------------------------------------------
//
// Every body is `.strict()`. None carries the author's account or organisation, the channel, the
// language, the status or the verification: the server derives each of them (data-model §7).

/**
 * A display name: what the review is shown under. No `@`, so an e-mail address cannot be one. An empty
 * one is the author's choice to be shown as *Anonymous customer* (FR-011).
 */
const displayNameSchema = z
  .string()
  .trim()
  .max(60)
  .refine((value) => !value.includes('@'), { message: 'A display name cannot hold an e-mail address.' });
const ratingSchema = z.number().int().min(1).max(5);
const titleSchema = z.string().trim().max(120);
const reviewBodySchema = z.string().trim().max(5000);

/**
 * How the badge of a public review reads (FR-092): `order`, *Verified purchase*; `source`, *Verified
 * purchase (previous shop)*; `none`, *Imported, not verified* when `imported`, else *Not verified*.
 */
export const productReviewVerificationMarkerSchema = z.enum(['order', 'source', 'none']);
export type ProductReviewVerificationMarker = z.infer<typeof productReviewVerificationMarkerSchema>;

/** One approved review as anybody may read it. No id of a person or an organisation (FR-034). */
export const productReviewPublicSchema = z
  .object({
    id: z.string().uuid(),
    rating: ratingSchema,
    title: z.string().nullable(),
    body: z.string().nullable(),
    /** `null` renders *Anonymous customer*. */
    displayName: z.string().nullable(),
    language: z.string(),
    verification: productReviewVerificationMarkerSchema,
    imported: z.boolean(),
    /** An operator replaced part of the text (FR-027). */
    editedByShop: z.boolean(),
    createdAt: isoDateTimeSchema,
    reply: z.object({ body: z.string(), repliedAt: isoDateTimeSchema }).strict().nullable(),
  })
  .strict();
export type ProductReviewPublic = z.infer<typeof productReviewPublicSchema>;

/** The counts over exactly the reviews the page can list (FR-033). */
export const productReviewSummarySchema = z
  .object({
    /** JSON-LD `ratingCount`. */
    reviewCount: z.number().int().nonnegative(),
    /** JSON-LD `reviewCount`: the reviews with a title or a body. */
    textReviewCount: z.number().int().nonnegative(),
    /** One decimal; null when nothing is counted. */
    averageRating: z.number().min(0).max(5).nullable(),
    /** The reviews rated 1, 2, 3, 4 and 5. */
    distribution: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]),
    verifiedCount: z.number().int().nonnegative(),
  })
  .strict();
export type ProductReviewSummary = z.infer<typeof productReviewSummarySchema>;

export const productReviewsPageSchema = z
  .object({
    productId: z.string().uuid(),
    /** The channel offers reviews (`channel_enabled`). */
    offered: z.boolean(),
    /**
     * The weakest submission policy the visible reviews were collected under (FR-090, research R-27):
     * `verified_buyers` only when every channel of the pool is, and no visible storefront review is
     * unverified.
     */
    statementPolicy: productReviewSubmissionPolicySchema,
    moderationMode: productReviewModerationModeSchema,
    /** The operator's statement for the page language; null shows the built-in default (FR-090). */
    verificationStatement: z.string().nullable(),
    languageDisplay: productReviewLanguageDisplaySchema,
    summary: productReviewSummarySchema,
    reviews: z.array(productReviewPublicSchema),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(50),
    pageCount: z.number().int().min(0),
  })
  .strict();
export type ProductReviewsPage = z.infer<typeof productReviewsPageSchema>;

export const productReviewsPageQuerySchema = z
  .object({ page: z.coerce.number().int().min(1).max(10_000).default(1) })
  .strict();
export type ProductReviewsPageQuery = z.infer<typeof productReviewsPageQuerySchema>;

/** The most products one listing summaries read names. */
export const PRODUCT_REVIEW_SUMMARIES_MAX_IDS = 60;

/** `?productIds=<uuid>,<uuid>,…` — 1–60 ids; a repeated id is asked once. */
export const productReviewSummariesQuerySchema = z
  .object({
    productIds: z
      .string()
      .transform((value) => value.split(',').map((id) => id.trim()).filter((id) => id !== ''))
      .pipe(z.array(z.string().uuid()).min(1).max(PRODUCT_REVIEW_SUMMARIES_MAX_IDS))
      .transform((ids) => [...new Set(ids)]),
  })
  .strict();
export type ProductReviewSummariesQuery = z.infer<typeof productReviewSummariesQuerySchema>;

/** Only the ids available to the reader with at least one visible review; the rest are absent. */
export const productReviewSummariesResponseSchema = z
  .object({
    summaries: z.record(
      z.string().uuid(),
      z.object({ reviewCount: z.number().int().positive(), averageRating: z.number().min(1).max(5) }).strict(),
    ),
  })
  .strict();
export type ProductReviewSummariesResponse = z.infer<typeof productReviewSummariesResponseSchema>;

/**
 * `GET /api/v1/product-reviews/listing` (#2973): whether lists of products on the request channel show
 * averages — true only while the channel offers reviews and **Average on product lists** is on. A
 * storefront that reads false asks for no summaries.
 */
export const productReviewsListingSchema = z.object({ listingStars: z.boolean() }).strict();
export type ProductReviewsListing = z.infer<typeof productReviewsListingSchema>;

/** The route's whole answer, in the API envelope. */
export const productReviewsListingResponseSchema = z.object({ data: productReviewsListingSchema }).strict();
export type ProductReviewsListingResponse = z.infer<typeof productReviewsListingResponseSchema>;

/** `on_behalf`: the session was opened by an administrator on the customer's behalf (FR-010a). */
export const PRODUCT_REVIEW_ELIGIBILITY_REASONS = ['ok', 'already_reviewed', 'purchase_required', 'not_offered', 'on_behalf'] as const;

export const productReviewEligibilitySchema = z
  .object({
    canReview: z.boolean(),
    reason: z.enum(PRODUCT_REVIEW_ELIGIBILITY_REASONS),
    existingReviewId: z.string().uuid().nullable(),
    /** Computed on a `verified_buyers` channel only; null elsewhere (review S13). */
    wouldBeVerified: z.boolean().nullable(),
    /**
     * The name a review would be shown under ("First L."); null for an account without a name, which
     * the storefront shows as *Anonymous customer* in the reader's language.
     */
    defaultDisplayName: z.string().nullable(),
    /** A signed-in shopper may report reviews on this page (User Story 5). */
    canReport: z.boolean(),
  })
  .strict();
export type ProductReviewEligibility = z.infer<typeof productReviewEligibilitySchema>;

export const productReviewCreateInputSchema = z
  .object({
    productId: z.string().uuid(),
    rating: ratingSchema,
    title: titleSchema.optional(),
    body: reviewBodySchema.optional(),
    /** Defaulted from the account ("First L.") when omitted; none when empty, or when the account has no name. */
    displayName: displayNameSchema.optional(),
  })
  .strict();
export type ProductReviewCreateInput = z.infer<typeof productReviewCreateInputSchema>;

/** An author's edit: at least one field, and the version read. An empty title, body or display name clears it. */
export const productReviewUpdateInputSchema = z
  .object({
    rating: ratingSchema.optional(),
    title: titleSchema.optional(),
    body: reviewBodySchema.optional(),
    displayName: displayNameSchema.optional(),
    expectedVersion: z.number().int().min(1),
  })
  .strict()
  .refine(
    (input) => input.rating !== undefined || input.title !== undefined || input.body !== undefined || input.displayName !== undefined,
    { message: 'Name at least one of rating, title, body and displayName.' },
  );
export type ProductReviewUpdateInput = z.infer<typeof productReviewUpdateInputSchema>;

/** A shopper's abuse report of a review (User Story 5, FR-040). The reporter is the session's. */
export const productReviewReportInputSchema = z.object({ reason: productReviewReportReasonSchema }).strict();
export type ProductReviewReportInput = z.infer<typeof productReviewReportInputSchema>;

/** The author's own review, on every channel. Never the internal note. */
export const productReviewOwnSchema = productReviewPublicSchema
  .extend({
    productId: z.string().uuid(),
    /** The product's name at the request's channel and language; null when it is not available there. */
    productName: z.string().nullable(),
    productPath: z.string().nullable(),
    status: productReviewStatusSchema,
    rejectionReason: productReviewRejectionReasonSchema.nullable(),
    salesChannelId: z.string().uuid(),
    version: z.number().int(),
  })
  .strict();
export type ProductReviewOwn = z.infer<typeof productReviewOwnSchema>;

export const productReviewOwnPageSchema = z
  .object({
    reviews: z.array(productReviewOwnSchema),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    pageCount: z.number().int().min(0),
  })
  .strict();
export type ProductReviewOwnPage = z.infer<typeof productReviewOwnPageSchema>;

// --- Admin API (contracts/admin-api.md; FR-020 – FR-028, FR-094) ---------------------------------
//
// Every body is `.strict()`. No request field and no reason code refers to the rating, except the
// list's `rating` filter, which reads it and is refused on the pending queue (review S7).

/** The permission codes the module's admin routes are gated by. */
export const PRODUCT_REVIEWS_PERMISSIONS = {
  /** The list, the detail and the summaries. */
  READ: 'product_reviews:read',
  /** Approve, reject, reply, redact, dismiss reports, delete. */
  MODERATE: 'product_reviews:moderate',
  /** Bring in reviews from another system, through the import/export centre. */
  IMPORT: 'product_reviews:import',
} as const;

/** The most reviews one bulk request names (FR-022). */
export const PRODUCT_REVIEW_BULK_MAX_IDS = 200;

/** The list's orders. The pending queue refuses the two by rating (FR-020). */
export const PRODUCT_REVIEW_ADMIN_SORTS = ['oldest', 'newest', 'rating_asc', 'rating_desc', 'reports_desc'] as const;
export type ProductReviewAdminSort = (typeof PRODUCT_REVIEW_ADMIN_SORTS)[number];

const queryBoolean = z.enum(['true', 'false']).transform((value) => value === 'true');
const internalNoteSchema = z.string().trim().max(1000);

export const productReviewAdminListQuerySchema = z
  .object({
    status: z.enum([...PRODUCT_REVIEW_STATUSES, 'all']).default('pending'),
    salesChannelId: z.string().uuid().optional(),
    language: z.string().min(1).max(16).optional(),
    rating: z.coerce.number().int().min(1).max(5).optional(),
    verified: queryBoolean.optional(),
    /** Reviews with an open report. */
    reported: queryBoolean.optional(),
    verification: productReviewVerificationMarkerSchema.optional(),
    source: productReviewSourceSchema.optional(),
    productId: z.string().uuid().optional(),
    customerAccountId: z.string().uuid().optional(),
    redacted: queryBoolean.optional(),
    /** Searched in title, body and display name. */
    q: z.string().trim().min(2).max(200).optional(),
    /** `oldest` on the pending queue, `newest` elsewhere, when omitted. */
    sort: z.enum(PRODUCT_REVIEW_ADMIN_SORTS).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict()
  .superRefine((query, issues) => {
    // The pending queue is worked oldest first, never by rating (FR-020, FR-094; review S7).
    if (query.status !== 'pending') return;
    if (query.rating !== undefined) {
      issues.addIssue({ code: z.ZodIssueCode.custom, path: ['rating'], message: 'The pending queue cannot be filtered by rating.' });
    }
    if (query.sort === 'rating_asc' || query.sort === 'rating_desc') {
      issues.addIssue({ code: z.ZodIssueCode.custom, path: ['sort'], message: 'The pending queue cannot be sorted by rating.' });
    }
  })
  .transform((query) => ({ ...query, sort: query.sort ?? (query.status === 'pending' ? 'oldest' : 'newest') }));
export type ProductReviewAdminListQuery = z.infer<typeof productReviewAdminListQuerySchema>;

/** One review as an operator reads it: the public shape and the moderation facts. */
export const productReviewAdminRowSchema = productReviewPublicSchema
  .extend({
    productId: z.string().uuid(),
    /** The product's name at the review's channel and language; null when the product is gone. */
    productName: z.string().nullable(),
    productSku: z.string().nullable(),
    salesChannelId: z.string().uuid(),
    status: productReviewStatusSchema,
    rejectionReason: productReviewRejectionReasonSchema.nullable(),
    internalNote: z.string().nullable(),
    source: productReviewSourceSchema,
    verificationBasis: productReviewVerificationBasisSchema.nullable(),
    /** The order that verified the purchase, for an operator who may open it. */
    verifiedOrderId: z.string().uuid().nullable(),
    verifiedCheckedAt: isoDateTimeSchema.nullable(),
    /** The purchase behind the current text was confirmed once and is not any more. Never with a reason or an order. */
    verificationLost: z.boolean(),
    redactedAt: isoDateTimeSchema.nullable(),
    redactionReason: productReviewRedactionReasonSchema.nullable(),
    externalSource: z.string().nullable(),
    externalId: z.string().nullable(),
    /** Null for an imported or an anonymised review. */
    customerAccountId: z.string().uuid().nullable(),
    /** The account's name, for an administrator who also holds `customers:read`; null for anybody else. */
    customerName: z.string().nullable(),
    openReportCount: z.number().int().nonnegative(),
    moderatedByAdminUserId: z.string().uuid().nullable(),
    statusChangedAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
    version: z.number().int().min(1),
  })
  .strict();
export type ProductReviewAdminRow = z.infer<typeof productReviewAdminRowSchema>;

export const productReviewAdminListResponseSchema = z
  .object({
    reviews: z.array(productReviewAdminRowSchema),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    total: z.number().int().nonnegative(),
    pageCount: z.number().int().nonnegative(),
    /** The oldest review waiting for moderation among the filtered ones, whatever the page; null when none waits. */
    oldestPendingAt: isoDateTimeSchema.nullable(),
  })
  .strict();
export type ProductReviewAdminListResponse = z.infer<typeof productReviewAdminListResponseSchema>;

/** The reports about a review, by reason. Who reported is not shown to operators (v1). */
export const productReviewAdminReportSchema = z
  .object({
    id: z.string().uuid(),
    reason: productReviewReportReasonSchema,
    status: productReviewReportStatusSchema,
    createdAt: isoDateTimeSchema,
  })
  .strict();

export const productReviewAdminDetailSchema = productReviewAdminRowSchema
  .extend({ reports: z.array(productReviewAdminReportSchema) })
  .strict();
export type ProductReviewAdminDetail = z.infer<typeof productReviewAdminDetailSchema>;

const distributionSchema = z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int(), z.number().int()]);

export const productReviewAdminSummariesQuerySchema = z.object({ productId: z.string().uuid() }).strict();

/** Per writing channel, for the product's own reviews tab (FR-026, FR-028). */
export const productReviewAdminSummariesResponseSchema = z
  .object({
    productId: z.string().uuid(),
    channels: z.array(
      z
        .object({
          salesChannelId: z.string().uuid(),
          /** Approved reviews. */
          reviewCount: z.number().int().nonnegative(),
          averageRating: z.number().min(0).max(5).nullable(),
          distribution: distributionSchema,
          verifiedCount: z.number().int().nonnegative(),
          pendingCount: z.number().int().nonnegative(),
          /** The ratings of the rejected reviews, so a pattern of rejecting low ratings shows (FR-028). */
          rejectedDistribution: distributionSchema,
          oldestPendingAt: isoDateTimeSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type ProductReviewAdminSummariesResponse = z.infer<typeof productReviewAdminSummariesResponseSchema>;

const expectedVersionSchema = z.number().int().min(1);

export const productReviewApproveInputSchema = z.object({ expectedVersion: expectedVersionSchema }).strict();
export type ProductReviewApproveInput = z.infer<typeof productReviewApproveInputSchema>;

/** `other` without a note is refused by the Command (`422 PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED`). */
export const productReviewRejectInputSchema = z
  .object({
    expectedVersion: expectedVersionSchema,
    reason: productReviewRejectionReasonSchema,
    internalNote: internalNoteSchema.optional(),
  })
  .strict();
export type ProductReviewRejectInput = z.infer<typeof productReviewRejectInputSchema>;

/** Explicit ids only: there is no "everything matching the filter" (FR-022, FR-094). */
export const productReviewBulkModerateInputSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    ids: z
      /** With the version read, so a review edited since is refused rather than decided unread. */
      .array(z.object({ id: z.string().uuid(), expectedVersion: expectedVersionSchema }).strict())
      .min(1)
      .max(PRODUCT_REVIEW_BULK_MAX_IDS)
      .refine((ids) => new Set(ids.map(({ id }) => id.toLowerCase())).size === ids.length, { message: 'Name each review once.' }),
    reason: productReviewRejectionReasonSchema.optional(),
    internalNote: internalNoteSchema.optional(),
  })
  .strict()
  .refine((input) => input.action !== 'reject' || input.reason !== undefined, {
    message: 'A rejection needs a reason.',
    path: ['reason'],
  });
export type ProductReviewBulkModerateInput = z.infer<typeof productReviewBulkModerateInputSchema>;

export const productReviewBulkModerateResponseSchema = z
  .object({
    succeeded: z.array(z.string().uuid()),
    failed: z.array(z.object({ id: z.string().uuid(), code: z.string() }).strict()),
  })
  .strict();
export type ProductReviewBulkModerateResponse = z.infer<typeof productReviewBulkModerateResponseSchema>;

/** A replaced text: an empty one clears it. */
const redactedText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => (value === '' ? null : value));

/**
 * A redaction (FR-027): the texts replaced, why, and never the rating. Nothing of what is replaced is
 * kept (research R-15).
 */
export const productReviewRedactInputSchema = z
  .object({
    expectedVersion: expectedVersionSchema,
    reason: productReviewRedactionReasonSchema,
    /** Required with `other`; kept on the review, never in the audit entry. */
    internalNote: internalNoteSchema.optional(),
    title: redactedText(120).optional(),
    body: redactedText(5000).optional(),
    displayName: redactedText(60)
      .refine((value) => value === null || !value.includes('@'), { message: 'A display name cannot hold an e-mail address.' })
      .optional(),
  })
  .strict()
  .refine((input) => input.title !== undefined || input.body !== undefined || input.displayName !== undefined, {
    message: 'Name at least one of title, body and displayName.',
  })
  .refine((input) => input.reason !== 'other' || (input.internalNote ?? '') !== '', {
    message: 'A redaction for another reason needs a note.',
    path: ['internalNote'],
  });
export type ProductReviewRedactInput = z.infer<typeof productReviewRedactInputSchema>;

/** The shop's one public reply (FR-021). */
export const productReviewReplyInputSchema = z.object({ body: z.string().trim().min(1).max(2000) }).strict();
export type ProductReviewReplyInput = z.infer<typeof productReviewReplyInputSchema>;

// --- Events (contracts/ports-and-events.md §4) ---------------------------------------------------

export const PRODUCT_REVIEW_EVENTS = {
  SUBMITTED: 'product_review.submitted.v1',
  STATUS_CHANGED: 'product_review.status_changed.v1',
  DELETED: 'product_review.deleted.v1',
  VERIFICATION_CHANGED: 'product_review.verification_changed.v1',
  REDACTED: 'product_review.redacted.v1',
} as const;

/**
 * Every payload is strict and holds ids and codes only: never the rating, a text, a name, or the
 * author's account or organisation. A subscriber that needs more reads the review itself.
 */
const productReviewEventBaseSchema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    reviewId: z.string().uuid(),
    productId: z.string().uuid(),
    salesChannelId: z.string().uuid(),
  })
  .strict();

export const ProductReviewSubmittedEventV1Schema = productReviewEventBaseSchema
  .extend({ status: productReviewStatusSchema })
  .strict();
export type ProductReviewSubmittedEventV1 = z.infer<typeof ProductReviewSubmittedEventV1Schema>;

export const ProductReviewStatusChangedEventV1Schema = productReviewEventBaseSchema
  .extend({ from: productReviewStatusSchema, to: productReviewStatusSchema })
  .strict();
export type ProductReviewStatusChangedEventV1 = z.infer<typeof ProductReviewStatusChangedEventV1Schema>;

export const ProductReviewDeletedEventV1Schema = productReviewEventBaseSchema;
export type ProductReviewDeletedEventV1 = z.infer<typeof ProductReviewDeletedEventV1Schema>;

export const ProductReviewVerificationChangedEventV1Schema = productReviewEventBaseSchema
  .extend({ verified: z.boolean() })
  .strict();
export type ProductReviewVerificationChangedEventV1 = z.infer<typeof ProductReviewVerificationChangedEventV1Schema>;

export const ProductReviewRedactedEventV1Schema = productReviewEventBaseSchema;
export type ProductReviewRedactedEventV1 = z.infer<typeof ProductReviewRedactedEventV1Schema>;

export const PRODUCT_REVIEW_EVENT_SCHEMAS = {
  [PRODUCT_REVIEW_EVENTS.SUBMITTED]: ProductReviewSubmittedEventV1Schema,
  [PRODUCT_REVIEW_EVENTS.STATUS_CHANGED]: ProductReviewStatusChangedEventV1Schema,
  [PRODUCT_REVIEW_EVENTS.DELETED]: ProductReviewDeletedEventV1Schema,
  [PRODUCT_REVIEW_EVENTS.VERIFICATION_CHANGED]: ProductReviewVerificationChangedEventV1Schema,
  [PRODUCT_REVIEW_EVENTS.REDACTED]: ProductReviewRedactedEventV1Schema,
} as const;

// --- Review requests (`data-model.md` §4) ----------------------------------------------------------

/** The consent purpose a review request is sent under, in the communication-consent register. */
export const PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE = 'product_reviews.review_requests';

export const PRODUCT_REVIEW_REQUEST_STATUSES = ['scheduled', 'sent', 'skipped', 'cancelled'] as const;
export type ProductReviewRequestStatus = (typeof PRODUCT_REVIEW_REQUEST_STATUSES)[number];

/** Why a request was closed without an e-mail. */
export const PRODUCT_REVIEW_REQUEST_SKIP_REASONS = [
  'no_consent',
  'order_cancelled',
  'late',
  'nothing_to_review',
  'disabled',
  'no_recipient',
  'logged',
] as const;
export type ProductReviewRequestSkipReason = (typeof PRODUCT_REVIEW_REQUEST_SKIP_REASONS)[number];

/** `GET`, `POST` and `DELETE /api/v1/me/product-reviews/request-consent`. */
export const productReviewRequestConsentStateSchema = z
  .object({
    /** Whether the request's sales channel sends review requests. */
    offered: z.boolean(),
    active: z.boolean(),
    grantedAt: isoDateTimeSchema.nullable(),
    source: communicationConsentSourceSchema.nullable(),
    /**
     * What to show, in the request's language. `null` while nothing can be agreed to; `offered` is then
     * `false`. `active` can be `true`: a consent given before the shop's own text stopped naming the sender.
     */
    wording: communicationConsentWordingSchema.nullable(),
  })
  .strict();
export type ProductReviewRequestConsentState = z.infer<typeof productReviewRequestConsentStateSchema>;

/** `orderId` names the order a consent was given with, and only the checkout has one. */
export const productReviewRequestConsentGrantSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('checkout'), orderId: uuidSchema.optional(), textHash: communicationConsentTextHashSchema }).strict(),
  z.object({ source: z.literal('account'), textHash: communicationConsentTextHashSchema }).strict(),
]);
export type ProductReviewRequestConsentGrant = z.infer<typeof productReviewRequestConsentGrantSchema>;

// --- Import and export of historical reviews (contracts/import-csv.md, contracts/ports-and-events.md §2)

/** The columns of the *Product reviews* file, in the order an export writes them. */
export const PRODUCT_REVIEW_CSV_COLUMNS = [
  'sku',
  'rating',
  'title',
  'body',
  'author_name',
  'created_at',
  'language',
  'channel',
  'status',
  'verified_at_source',
  'source',
  'external_id',
  'reply',
  'reply_at',
] as const;
export type ProductReviewCsvColumn = (typeof PRODUCT_REVIEW_CSV_COLUMNS)[number];

/** The most reviews one file holds. */
export const PRODUCT_REVIEW_IMPORT_ROWS_MAX = 20_000;

/** The `source` an export gives the reviews written on this platform. */
export const PRODUCT_REVIEW_EXPORT_SOURCE = 'endora';

/** One row of the file as written: every value is text, and an absent one is the empty string. */
export type ProductReviewImportRow = Readonly<Record<ProductReviewCsvColumn, string>>;

/** Why a row is refused. A row is reported with the first reason that applies. */
export const PRODUCT_REVIEW_IMPORT_REFUSALS = [
  'unknown_channel',
  'language_not_offered',
  'invalid_rating',
  'title_too_long',
  'body_too_long',
  'invalid_author_name',
  'invalid_created_at',
  'invalid_status',
  'invalid_verified_at_source',
  'verified_requires_source',
  'invalid_source',
  'invalid_external_id',
  'reply_too_long',
  'invalid_reply_at',
  'unknown_sku',
] as const;
export type ProductReviewImportRefusal = (typeof PRODUCT_REVIEW_IMPORT_REFUSALS)[number];

export interface ProductReviewImportOptions {
  /** Validate and report; write nothing. */
  readonly dryRun: boolean;
  /** The language the refusals are worded in. */
  readonly language: TranslationLanguage;
}

/** What an import did, or on a dry run would do. A refused row does not stop the others. */
export interface ProductReviewImportReport {
  readonly imported: number;
  /** Rows whose `source` and `external_id` were imported before, or stand twice in the file. */
  readonly skippedDuplicates: number;
  readonly errors: ReadonlyArray<{
    /** 0-based over the rows handed over. */
    readonly index: number;
    readonly code: ProductReviewImportRefusal;
    readonly reason: string;
  }>;
}

/**
 * Container name: `productReviewImportPort`. Owner: `product_reviews`.
 *
 * The bulk import and export of reviews, for the import/export centre. An import runs one
 * `product_review.import` Command per 500 rows that has something to write, each its own transaction
 * with a counts-only audit entry: a run that breaks off keeps the batches before it, and the same file
 * can be sent again. **No permission is checked**: the caller is the gate. An administrator limited to
 * some organisations is refused the import (`403 PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY`), because an
 * imported review belongs to none, and exports the reviews of the organisations they reach.
 *
 * Module off ⇒ `MODULE_DISABLED`; a consumer asks presence first and does not offer the entity.
 */
export interface ProductReviewImportPort {
  importBatch(rows: readonly ProductReviewImportRow[], options: ProductReviewImportOptions): Promise<ProductReviewImportReport>;
  exportRows(): AsyncIterable<ProductReviewImportRow>;
}

/** The query string of `POST /api/v1/admin/import/product-reviews`. */
export const productReviewImportQuerySchema = z
  .object({
    dryRun: z.enum(['true', 'false']).optional(),
    fileName: z.string().trim().min(1).max(255).optional(),
  })
  .strict();
export type ProductReviewImportQuery = z.infer<typeof productReviewImportQuerySchema>;
