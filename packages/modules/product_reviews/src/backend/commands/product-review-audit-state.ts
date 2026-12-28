import type { ProductReview } from '../entities/product-review.entity.js';

/**
 * What the audit entry of a Command that writes a review may say (`specs/conventions/audit-state.md`,
 * `specs/215-product-reviews/data-model.md` §1).
 *
 * A `ProductReview` is `@CustomerScoped`, and the platform audit log is one global table read without
 * Organization reach. So an entry carries ids, codes, dates, booleans and counts: never the rating, a
 * text, a name, the internal note, the reply or whose review it is. A change of one of those is named
 * in `changedFields` and its value is recorded nowhere: there is no value store, and for a redaction
 * there must not be one, because it would keep what the redaction removes (research R-15).
 */

/**
 * Every top-level key the audit state of a review Command may hold. Anything else is a value until
 * somebody classifies it on purpose.
 */
export const PRODUCT_REVIEW_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // Ids: the review, its product (a global record) and its channel.
  'id',
  'productId',
  'salesChannelId',
  // Codes.
  'language',
  'status',
  'previousStatus',
  'rejectionReason',
  'verificationBasis',
  'redactionReason',
  // The reason a shopper gave for a report. Who reported is the entry's actor, not its state.
  'reportReason',
  'source',
  // Booleans, dates and counts.
  'verified',
  'redactedAt',
  'version',
  'openReportCount',
  // The sorted names of what changed, never a value.
  'changedFields',
  // The counts of the batch Commands: erasure and retention.
  'reviews',
  'reports',
  'internalNotes',
  'authorWrites',
  'requests',
  // The counts of an imported batch.
  'imported',
  'duplicates',
  'verifiedAtSource',
  'notVerified',
  // Why a review request was closed without an e-mail: a code.
  'skipReason',
]);

/** The audited shape of a review. */
export function snapshotProductReview(review: ProductReview): Record<string, unknown> {
  return {
    id: review.id,
    productId: review.productId,
    salesChannelId: review.salesChannelId,
    language: review.language,
    status: review.status,
    rejectionReason: review.rejectionReason,
    verified: review.verified,
    verificationBasis: review.verificationBasis,
    redactionReason: review.redactionReason,
    redactedAt: review.redactedAt?.toISOString() ?? null,
    source: review.source,
    version: review.version,
    openReportCount: review.openReportCount,
  };
}

/** The values whose change is recorded by name only. */
export type ProductReviewContent = Pick<ProductReview, 'rating' | 'title' | 'body' | 'displayName' | 'replyBody'>;

/** The name a content field is recorded under. */
const CONTENT_FIELDS: ReadonlyArray<readonly [name: string, property: keyof ProductReviewContent]> = [
  ['body', 'body'],
  ['displayName', 'displayName'],
  ['rating', 'rating'],
  ['reply', 'replyBody'],
  ['title', 'title'],
];

/** The sorted names of the content fields that differ. */
export function changedFieldsOf(before: ProductReviewContent, after: ProductReviewContent): string[] {
  return CONTENT_FIELDS.filter(([, property]) => before[property] !== after[property]).map(([name]) => name);
}
