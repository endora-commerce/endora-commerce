import { ApiError, defineEnumLabels } from '@endora-commerce/admin-kit/lib';
import type {
  ProductReviewAdminSort,
  ProductReviewRedactionReason,
  ProductReviewRejectionReason,
  ProductReviewReportReason,
  ProductReviewSource,
  ProductReviewStatus,
  ProductReviewVerificationMarker,
} from '@endora-commerce/contracts';
import type { ReviewStatusTab } from './review-list.js';

/**
 * The vocabulary the review screens show (`specs/215-product-reviews/contracts/admin-surfaces.md` §2,
 * issue #1434): each code once, with its key in this module's bundles. A value a map does not declare
 * is shown as itself.
 */

export const reviewStatusLabels = defineEnumLabels<ProductReviewStatus>({
  pending: 'status.pending',
  approved: 'status.approved',
  rejected: 'status.rejected',
});

export const reviewStatusTabLabels = defineEnumLabels<ReviewStatusTab>({
  pending: 'list.tab.pending',
  approved: 'list.tab.approved',
  rejected: 'list.tab.rejected',
  all: 'list.tab.all',
});

/** None of them is about the rating (FR-094). */
export const rejectionReasonLabels = defineEnumLabels<ProductReviewRejectionReason>({
  spam: 'rejectionReason.spam',
  offensive: 'rejectionReason.offensive',
  off_topic: 'rejectionReason.off_topic',
  personal_data: 'rejectionReason.personal_data',
  not_a_product_review: 'rejectionReason.not_a_product_review',
  other: 'rejectionReason.other',
});

export const reportReasonLabels = defineEnumLabels<ProductReviewReportReason>({
  spam: 'reportReason.spam',
  offensive: 'reportReason.offensive',
  off_topic: 'reportReason.off_topic',
  personal_data: 'reportReason.personal_data',
  other: 'reportReason.other',
});

export const redactionReasonLabels = defineEnumLabels<ProductReviewRedactionReason>({
  personal_data: 'redactionReason.personal_data',
  offensive: 'redactionReason.offensive',
  other: 'redactionReason.other',
});

export const reviewSourceLabels = defineEnumLabels<ProductReviewSource>({
  storefront: 'source.storefront',
  import: 'source.import',
});

export const verificationLabels = defineEnumLabels<ProductReviewVerificationMarker>({
  order: 'verification.order',
  source: 'verification.source',
  none: 'verification.none',
});

export const reviewSortLabels = defineEnumLabels<ProductReviewAdminSort>({
  oldest: 'list.sort.oldest',
  newest: 'list.sort.newest',
  rating_asc: 'list.sort.rating_asc',
  rating_desc: 'list.sort.rating_desc',
  reports_desc: 'list.sort.reports_desc',
});

/** The code a refused request answered, or `null` for a failure that produced no envelope. */
export function errorCodeOf(error: unknown): string | null {
  return error instanceof ApiError ? error.envelope.error.code : null;
}

/** The sentence the backend resolved in the reader's language, or `fallback`. */
export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.envelope.error.message : fallback;
}
