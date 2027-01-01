import type { EntityManager } from '@mikro-orm/postgresql';
import { PRODUCT_REVIEW_EVENTS, type ProductReviewRedactedEventV1, type ProductReviewRedactionReason } from '@endora-commerce/contracts';
import type { Command, CommandEvent } from '@endora-commerce/platform/commands';
import type { ProductReview } from '../entities/product-review.entity.js';
import { changedFieldsOf, snapshotProductReview } from './product-review-audit-state.js';
import { assertVersion, lockedReviewOrRefuse, reviewEventBase } from './review-moderation.command.js';

/**
 * `product_review.redact` (`specs/215-product-reviews/` FR-027, owner ruling OQ-2, research R-15): an
 * operator replaces a review's title, text or display name, and never its rating.
 *
 * **The original survives nowhere.** The row is overwritten in place; the audit entry names the
 * changed fields and the reason, never a value; the event carries ids; nothing is logged; and the module
 * has no table that keeps a previous text. That is the point of a redaction, and a reason to say in
 * the documentation that it must not change what the review means (FR-095).
 *
 * The lock order is the operator's: the row, then the summary (`review-moderation.command.ts`).
 */

export const PRODUCT_REVIEW_REDACT_ACTION = 'product_review.redact';

/** The replaced texts: `null` clears one, an absent key keeps it. */
export interface RedactedTexts {
  readonly title?: string | null | undefined;
  readonly body?: string | null | undefined;
  readonly displayName?: string | null | undefined;
}

export interface RedactReviewInput {
  readonly reviewId: string;
  readonly expectedVersion: number;
  readonly reason: ProductReviewRedactionReason;
  /** Required with `other` by the request schema; kept on the review, never in the audit entry. */
  readonly internalNote?: string | undefined;
  readonly changes: RedactedTexts;
  readonly summaries: { recomputeProduct(em: EntityManager, productId: string): Promise<void> };
  readonly now?: Date;
}

const replaced = (value: string | null | undefined, current: string | null): string | null =>
  value === undefined ? current : value === null || value === '' ? null : value;

export function redactReviewCommand(input: RedactReviewInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  let redacted = false;
  return {
    action: PRODUCT_REVIEW_REDACT_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async (ctx) => {
      const tx = ctx.em as EntityManager;
      const review = await lockedReviewOrRefuse(tx, input.reviewId);
      assertVersion(review, input.expectedVersion);
      const current = {
        rating: review.rating,
        title: review.title ?? null,
        body: review.body ?? null,
        displayName: review.displayName ?? null,
        replyBody: review.replyBody ?? null,
      };
      const next = {
        ...current,
        title: replaced(input.changes.title, current.title),
        body: replaced(input.changes.body, current.body),
        displayName: replaced(input.changes.displayName, current.displayName),
      };
      const note = input.internalNote?.trim() ? input.internalNote.trim() : (review.internalNote ?? null);
      const changedFields = changedFieldsOf(current, next);
      if (changedFields.length === 0) return { result: review, skipAudit: true };
      if (note !== (review.internalNote ?? null)) changedFields.push('internalNote');
      changedFields.sort();

      const before = snapshotProductReview(review);
      review.title = next.title;
      review.body = next.body;
      review.displayName = next.displayName;
      review.internalNote = note;
      review.redactedAt = now;
      review.redactedByAdminUserId = ctx.actor.actorAdminUserId;
      review.redactionReason = input.reason;
      review.updatedAt = now;
      review.version += 1;
      await tx.flush();
      // The text count of the public summary moves when a title and a body both go.
      if (review.status === 'approved') await input.summaries.recomputeProduct(tx, review.productId);
      redacted = true;
      return { result: review, before, after: { ...snapshotProductReview(review), changedFields } };
    },
    event: (review): CommandEvent | undefined => {
      if (!redacted) return undefined;
      const payload: ProductReviewRedactedEventV1 = reviewEventBase(review, now);
      return { eventName: PRODUCT_REVIEW_EVENTS.REDACTED, payload };
    },
  };
}
