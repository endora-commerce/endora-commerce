import { z } from 'zod';
import { isoDateTimeSchema } from './common.js';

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
  /** Platform-wide: the terms that hold a review for manual moderation (research R-6). */
  BLOCKED_TERMS: 'product_reviews.blocked_terms',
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

/** A display name: what the review is shown under. No `@`, so an e-mail address cannot be one. */
const displayNameSchema = z
  .string()
  .trim()
  .min(1)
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

/** `on_behalf`: the session was opened by an administrator on the customer's behalf (FR-010a). */
export const PRODUCT_REVIEW_ELIGIBILITY_REASONS = ['ok', 'already_reviewed', 'purchase_required', 'not_offered', 'on_behalf'] as const;

export const productReviewEligibilitySchema = z
  .object({
    canReview: z.boolean(),
    reason: z.enum(PRODUCT_REVIEW_ELIGIBILITY_REASONS),
    existingReviewId: z.string().uuid().nullable(),
    /** Computed on a `verified_buyers` channel only; null elsewhere (review S13). */
    wouldBeVerified: z.boolean().nullable(),
    defaultDisplayName: z.string(),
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
    /** Defaulted from the account ("First L.") when omitted. */
    displayName: displayNameSchema.optional(),
  })
  .strict();
export type ProductReviewCreateInput = z.infer<typeof productReviewCreateInputSchema>;

/** An author's edit: at least one field, and the version read. An empty title or body clears it. */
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
