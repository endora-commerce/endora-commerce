import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import type { ProductReviewRequestSkipReason } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';

export const PRODUCT_REVIEW_REQUEST_CLOSE_ACTION = 'product_review_request.close';

/** What is to become of one due request. `postponed` leaves it scheduled for a later sweep. */
export type ReviewRequestDecision =
  | { readonly status: 'sent' }
  | { readonly status: 'skipped' | 'cancelled'; readonly reason: ProductReviewRequestSkipReason }
  | { readonly status: 'postponed' };

export type ReviewRequestCloseOutcome = ReviewRequestDecision['status'] | 'taken';

/** A claim older than this was left by a process that stopped: a send never takes so long. */
export const REQUEST_CLAIM_MS = 15 * 60 * 1000;

/**
 * `product_review_request.close`, its first step: takes one due request to send its e-mail. `false` when
 * another sweep has it or it is closed. Committed before the e-mail goes out and given back by
 * {@link releaseReviewRequestCommand} when it does not. It records nothing: what became of the request is
 * {@link closeReviewRequestCommand}'s entry.
 */
export function claimReviewRequestCommand(id: string): Command<boolean> {
  return {
    action: PRODUCT_REVIEW_REQUEST_CLOSE_ACTION,
    objectType: 'product_review_request',
    objectId: id,
    run: async ({ em }) => {
      const request = await scheduled(em as EntityManager, id, LockMode.PESSIMISTIC_PARTIAL_WRITE);
      if (request === null || isClaimed(request)) return { result: false, skipAudit: true };
      request.sendingSince = new Date();
      await em.flush();
      return { result: true, skipAudit: true };
    },
  };
}

/** Gives a claimed request back, for the next sweep: its e-mail did not go out. */
export function releaseReviewRequestCommand(id: string): Command<void> {
  return {
    action: PRODUCT_REVIEW_REQUEST_CLOSE_ACTION,
    objectType: 'product_review_request',
    objectId: id,
    run: async ({ em }) => {
      const request = await scheduled(em as EntityManager, id, LockMode.PESSIMISTIC_WRITE);
      if (request !== null) request.sendingSince = null;
      await em.flush();
      return { result: undefined, skipAudit: true };
    },
  };
}

/**
 * `product_review_request.close` — one due request, closed as sent or with its reason
 * (`specs/215-product-reviews/` FR-061, research R-14).
 *
 * It only writes what was decided, after the e-mail went out, so nothing but this write can keep a sent
 * e-mail from being recorded. An e-mail is at least once: a process that stops between the mail server's
 * answer and this Command leaves its claim behind, and a sweep sends again after {@link REQUEST_CLAIM_MS}.
 * The message id is the request's id on every try, which a mail client may use to fold the two together.
 * `claimed` is whether the caller holds the claim; without it, a request another sweep is sending is left
 * to that sweep. The entry holds ids and codes, not whose order it was.
 */
export function closeReviewRequestCommand(
  id: string,
  decision: Exclude<ReviewRequestDecision, { status: 'postponed' }>,
  claimed: boolean,
): Command<Exclude<ReviewRequestCloseOutcome, 'postponed'>> {
  return {
    action: PRODUCT_REVIEW_REQUEST_CLOSE_ACTION,
    objectType: 'product_review_request',
    objectId: id,
    run: async ({ em }) => {
      const request = await scheduled(em as EntityManager, id, LockMode.PESSIMISTIC_WRITE);
      if (request === null || (!claimed && isClaimed(request))) return { result: 'taken', skipAudit: true };
      const before = { id, salesChannelId: request.salesChannelId, status: request.status, skipReason: request.skipReason };
      request.status = decision.status;
      request.sendingSince = null;
      if (decision.status === 'sent') request.sentAt = new Date();
      else request.skipReason = decision.reason;
      await em.flush();
      return { result: decision.status, before, after: { ...before, status: request.status, skipReason: request.skipReason } };
    },
  };
}

const isClaimed = ({ sendingSince }: ProductReviewRequest): boolean =>
  sendingSince != null && Date.now() - sendingSince.getTime() < REQUEST_CLAIM_MS;

const scheduled = (em: EntityManager, id: string, lockMode: LockMode): Promise<ProductReviewRequest | null> =>
  em.findOne(ProductReviewRequest, { id, status: 'scheduled' }, { lockMode, refresh: true });
