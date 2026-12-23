import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import { PRODUCT_REVIEW_EVENTS, type ProductReviewVerificationChangedEventV1 } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { ProductReview } from '../entities/product-review.entity.js';
import type { PurchaseVerification } from '../services/purchase-verification.service.js';
import { snapshotProductReview } from './product-review-audit-state.js';
import { reviewEventBase } from './review-moderation.command.js';
import { lockAuthorWrites } from './review-submission.command.js';

/**
 * `product_review.reverify` (`specs/215-product-reviews/` FR-019, research R-5a) — writes what a
 * re-check of one review decided.
 *
 * The decision was made outside this transaction, from ports. So the Command locks the author, the row
 * and then the summary, the order the author's own writes take, and writes only while the review is the
 * one the decision was made about: the same version, stored order and author. Anything else is `stale`
 * and nothing is written; the caller asks again. An author erased meanwhile is one such case, and the
 * erasure stands.
 *
 * A dropped badge **keeps** `verified_order_id`, so that a settlement can restore the badge for that
 * order and no other. The status is never touched. Only a changed badge moves the version, recounts the
 * summary and is announced; the event says whether the review is verified, and nothing about an order.
 */

export const PRODUCT_REVIEW_REVERIFY_ACTION = 'product_review.reverify';

/** The review a decision was made about. */
export interface ReverifyBasis {
  readonly id: string;
  readonly version: number;
  readonly verifiedOrderId: string | null;
  readonly customerAccountId: string;
}

export type ReverifyOutcome = 'changed' | 'unchanged' | 'stale';

export interface ReverifyReviewInput {
  readonly basis: ReverifyBasis;
  readonly decision: PurchaseVerification;
  readonly summaries: { recomputeProduct(em: EntityManager, productId: string): Promise<void> };
  readonly now?: Date;
}

export interface ReverifyResult {
  readonly outcome: ReverifyOutcome;
  /** Set when the badge itself was granted or dropped. */
  readonly announced?: ProductReviewVerificationChangedEventV1;
}

export function reverifyReviewCommand(input: ReverifyReviewInput): Command<ReverifyResult> {
  const now = input.now ?? new Date();
  const { basis, decision } = input;
  return {
    action: PRODUCT_REVIEW_REVERIFY_ACTION,
    objectType: 'product_review',
    objectId: basis.id,
    run: async ({ em }) => {
      const tx = em as EntityManager;
      await lockAuthorWrites(tx, basis.customerAccountId);
      const review = await tx.findOne(ProductReview, { id: basis.id }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
      const current =
        review !== null &&
        review.version === basis.version &&
        (review.verifiedOrderId ?? null) === basis.verifiedOrderId &&
        review.customerAccountId === basis.customerAccountId;
      if (!current) return { result: { outcome: 'stale' }, skipAudit: true };

      const badgeChanged = review.verified !== decision.verified;
      const orderChanged = decision.verified && decision.verifiedOrderId !== basis.verifiedOrderId;
      if (!badgeChanged && !orderChanged) {
        // In SQL: the entity's `updated_at` moves with every flush, and nothing was updated.
        await tx.execute(
          'update "product_reviews" set "verified_checked_at" = ?, "verified_returns_checked" = ? where "id" = ?',
          [now, decision.returnsChecked, review.id],
        );
        return { result: { outcome: 'unchanged' }, skipAudit: true };
      }

      const before = snapshotProductReview(review);
      review.verified = decision.verified;
      review.verificationBasis = decision.verified ? 'order' : null;
      if (decision.verified) review.verifiedOrderId = decision.verifiedOrderId;
      review.verifiedCheckedAt = now;
      review.verifiedReturnsChecked = decision.returnsChecked;
      if (badgeChanged) review.version += 1;
      await tx.flush();
      if (badgeChanged && review.status === 'approved') await input.summaries.recomputeProduct(tx, review.productId);
      const result: ReverifyResult = badgeChanged
        ? { outcome: 'changed', announced: { ...reviewEventBase(review, now), verified: review.verified } }
        : { outcome: 'changed' };
      return {
        result,
        before,
        // By name only: which order it is stays in the module.
        after: { ...snapshotProductReview(review), changedFields: orderChanged ? ['verifiedOrder'] : [] },
      };
    },
    event: ({ announced }) =>
      announced === undefined ? undefined : { eventName: PRODUCT_REVIEW_EVENTS.VERIFICATION_CHANGED, payload: announced },
  };
}
