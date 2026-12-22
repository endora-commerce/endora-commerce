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
} as const;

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
