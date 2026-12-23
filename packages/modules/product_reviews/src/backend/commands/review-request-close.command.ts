import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import type { ProductReviewRequestSkipReason } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';

export const PRODUCT_REVIEW_REQUEST_CLOSE_ACTION = 'product_review_request.close';

/** What became of one due request. `postponed` leaves it scheduled for a later sweep. */
export type ReviewRequestDecision =
  | { readonly status: 'sent' }
  | { readonly status: 'skipped' | 'cancelled'; readonly reason: ProductReviewRequestSkipReason }
  | { readonly status: 'postponed' };

export type ReviewRequestCloseOutcome = ReviewRequestDecision['status'] | 'taken';

/**
 * `product_review_request.close` — one due request, sent or closed with its reason
 * (`specs/215-product-reviews/` FR-061, research R-14).
 *
 * The row is claimed `for update skip locked` for as long as `deliver` runs, so of two sweeps one sends
 * and the other finds it `taken`. The e-mail goes out inside the claim: a send that fails throws, the
 * claim is rolled back and the request stays due. It is therefore at least once: a process that dies
 * after the mail server took the message and before the claim is committed sends it again. The message id
 * is the request's id on every try, which a mail client may use to fold the two together; nothing here
 * prevents the second. The entry holds ids and codes, not whose order it was.
 */
export function closeReviewRequestCommand(
  id: string,
  deliver: (request: ProductReviewRequest) => Promise<ReviewRequestDecision>,
): Command<ReviewRequestCloseOutcome> {
  return {
    action: PRODUCT_REVIEW_REQUEST_CLOSE_ACTION,
    objectType: 'product_review_request',
    objectId: id,
    run: async ({ em }) => {
      const request = await (em as EntityManager).findOne(
        ProductReviewRequest,
        { id, status: 'scheduled' },
        { lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE, refresh: true },
      );
      if (request === null) return { result: 'taken', skipAudit: true };
      const decision = await deliver(request);
      if (decision.status === 'postponed') return { result: 'postponed', skipAudit: true };
      const before = { id, salesChannelId: request.salesChannelId, status: request.status, skipReason: request.skipReason };
      request.status = decision.status;
      if (decision.status === 'sent') request.sentAt = new Date();
      else request.skipReason = decision.reason;
      await em.flush();
      return { result: decision.status, before, after: { ...before, status: request.status, skipReason: request.skipReason } };
    },
  };
}
