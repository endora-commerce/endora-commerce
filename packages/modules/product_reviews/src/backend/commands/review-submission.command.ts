import { randomUUID } from 'node:crypto';
import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  PRODUCT_REVIEW_EVENTS,
  type ProductReviewModerationMode,
  type ProductReviewStatusChangedEventV1,
  type ProductReviewSubmittedEventV1,
  type ProductReviewVerificationChangedEventV1,
  type ProductReviewStatus,
  type ProductReviewSubmissionPolicy,
} from '@endora-commerce/contracts';
import type { Command, CommandEvent } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewAuthorWrite } from '../entities/product-review-author-write.entity.js';
import { decideInitialStatus, isHeldForModeration } from '../services/moderation-rules.js';
import type { PurchaseVerification } from '../services/purchase-verification.service.js';
import { changedFieldsOf, snapshotProductReview } from './product-review-audit-state.js';

/**
 * The author's three Commands (`specs/215-product-reviews/` data-model §1, contracts/storefront-api.md
 * §2; FR-010 – FR-018): `product_review.submit`, `product_review.update` and `product_review.delete`.
 *
 * Every one of them runs inside the bus's transaction and, before anything else, takes a
 * per-account `pg_advisory_xact_lock` and counts the account's writes of the last 24 hours. So two
 * concurrent writes of one account are serialised: they cannot both pass at 30, and a double submit
 * of one product finds the first review (the unique index on account × product is the backstop).
 *
 * Nothing the author sends decides the attribution, the channel, the language, the status or the
 * verification: the caller passes the ones the server resolved, and the request schemas refuse a body
 * that names them. The audit state holds names only (`product-review-audit-state.ts`).
 */

export const PRODUCT_REVIEW_SUBMIT_ACTION = 'product_review.submit';
export const PRODUCT_REVIEW_UPDATE_ACTION = 'product_review.update';
export const PRODUCT_REVIEW_DELETE_ACTION = 'product_review.delete';

/** The author writes one account may make in {@link AUTHOR_WRITE_WINDOW_MS} (FR-016). */
export const AUTHOR_WRITE_LIMIT = 30;
export const AUTHOR_WRITE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ReviewAuthor {
  readonly customerAccountId: string;
  readonly organizationId: string;
}

/** What the review's channel decides about a write. */
export interface ReviewWritePolicy {
  readonly submissionPolicy: ProductReviewSubmissionPolicy;
  readonly moderationMode: ProductReviewModerationMode;
  readonly blockedTerms: readonly string[];
}

interface SummaryRecount {
  recomputeProduct(em: EntityManager, productId: string): Promise<void>;
}

/**
 * Serialises one account's writes until the transaction ends. Taken before anything is read, by the
 * author's Commands, the re-check of a purchase and the erasure.
 */
export async function lockAuthorWrites(em: EntityManager, customerAccountId: string): Promise<void> {
  await em.execute('select pg_advisory_xact_lock(hashtext(?))', [`product_reviews:author:${customerAccountId}`]);
}

/** Refuses the write past the cap; the caller holds {@link lockAuthorWrites}. */
async function admitAuthorWrite(em: EntityManager, customerAccountId: string, now: Date): Promise<void> {
  const since = new Date(now.getTime() - AUTHOR_WRITE_WINDOW_MS);
  const where = { customerAccountId, at: { $gt: since } };
  if ((await em.count(ProductReviewAuthorWrite, where)) < AUTHOR_WRITE_LIMIT) return;
  const oldest = await em.findOne(ProductReviewAuthorWrite, where, { orderBy: { at: 'asc' } });
  const freesAt = (oldest?.at.getTime() ?? now.getTime()) + AUTHOR_WRITE_WINDOW_MS;
  const retryAfter = Math.max(1, Math.ceil((freesAt - now.getTime()) / 1000));
  throw new HttpError(
    429,
    ERROR_CODES.PRODUCT_REVIEW_RATE_LIMITED,
    'Too many review writes in the last 24 hours.',
    undefined,
    { 'Retry-After': String(retryAfter) },
  );
}

function recordAuthorWrite(em: EntityManager, customerAccountId: string, action: ProductReviewAuthorWrite['action'], at: Date): void {
  em.persist(em.create(ProductReviewAuthorWrite, { customerAccountId, action, at }));
}

/**
 * The caller's own review, or the refusal a missing one answers (FR-015: the two are one). Read under
 * a row lock, after the account's lock: the version compared is the one the write replaces, whether
 * the other writer is the author, an operator or the maintenance run.
 */
async function ownReviewOrRefuse(em: EntityManager, author: ReviewAuthor, reviewId: string): Promise<ProductReview> {
  const review = await em.findOne(ProductReview, { id: reviewId, customerAccountId: author.customerAccountId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
  if (!review) throw new HttpError(404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND, 'Product review not found.');
  return review;
}

function applyVerification(review: ProductReview, verification: PurchaseVerification, at: Date): void {
  review.verified = verification.verified;
  review.verificationBasis = verification.verified ? 'order' : null;
  review.verifiedOrderId = verification.verifiedOrderId;
  review.verifiedCheckedAt = at;
  review.verifiedReturnsChecked = verification.returnsChecked;
}

function eventBase(review: ProductReview, now: Date) {
  return {
    eventId: randomUUID(),
    occurredAt: now.toISOString(),
    reviewId: review.id,
    productId: review.productId,
    salesChannelId: review.salesChannelId,
  };
}

// --- product_review.submit -------------------------------------------------------------------------

export interface SubmitReviewInput {
  readonly author: ReviewAuthor;
  readonly productId: string;
  readonly salesChannelId: string;
  readonly language: string;
  readonly rating: number;
  readonly title: string | null;
  readonly body: string | null;
  /** Null for an author whose account has no name and who chose none. */
  readonly displayName: string | null;
  readonly policy: ReviewWritePolicy;
  /** The R-5 evaluation, in the author's own context, with this cut-off. */
  readonly verify: (cutOff: Date) => Promise<PurchaseVerification>;
  readonly summaries: SummaryRecount;
  readonly now?: Date;
}

export function submitReviewCommand(input: SubmitReviewInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  const id = randomUUID();
  return {
    action: PRODUCT_REVIEW_SUBMIT_ACTION,
    objectType: 'product_review',
    objectId: id,
    run: async ({ em }) => {
      const tx = em as EntityManager;
      const accountId = input.author.customerAccountId;
      await lockAuthorWrites(tx, accountId);
      await admitAuthorWrite(tx, accountId, now);
      const existing = await tx.findOne(ProductReview, { customerAccountId: accountId, productId: input.productId });
      if (existing) {
        throw new HttpError(409, ERROR_CODES.PRODUCT_REVIEW_ALREADY_EXISTS, 'You have already reviewed this product.', {
          reviewId: existing.id,
        });
      }
      const verification = await input.verify(now);
      if (input.policy.submissionPolicy === 'verified_buyers' && !verification.verified) {
        throw new HttpError(422, ERROR_CODES.PRODUCT_REVIEW_PURCHASE_REQUIRED, 'Only verified buyers can review this product.');
      }
      const texts = { title: input.title, body: input.body, displayName: input.displayName };
      const status = decideInitialStatus({
        mode: input.policy.moderationMode,
        verified: verification.verified,
        held: isHeldForModeration(texts, input.policy.blockedTerms),
      });
      const review = tx.create(ProductReview, {
        id,
        productId: input.productId,
        salesChannelId: input.salesChannelId,
        language: input.language,
        rating: input.rating,
        ...texts,
        status,
        source: 'storefront',
        customerAccountId: accountId,
        organizationId: input.author.organizationId,
        authoredAt: now,
        statusChangedAt: now,
        createdAt: now,
        updatedAt: now,
        version: 1,
      });
      applyVerification(review, verification, now);
      tx.persist(review);
      recordAuthorWrite(tx, accountId, 'submit', now);
      await tx.flush();
      if (status === 'approved') await input.summaries.recomputeProduct(tx, review.productId);
      return { result: review, before: null, after: snapshotProductReview(review) };
    },
    event: (review): CommandEvent => {
      const payload: ProductReviewSubmittedEventV1 = { ...eventBase(review, now), status: review.status };
      return { eventName: PRODUCT_REVIEW_EVENTS.SUBMITTED, payload };
    },
  };
}

// --- product_review.update -------------------------------------------------------------------------

export interface ReviewChanges {
  readonly rating?: number | undefined;
  /** An empty title, body or display name clears it. */
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly displayName?: string | undefined;
}

export interface UpdateReviewInput {
  readonly author: ReviewAuthor;
  readonly reviewId: string;
  readonly expectedVersion: number;
  readonly changes: ReviewChanges;
  /** The policy of the **review's** channel, which is where it is published. */
  readonly policy: ReviewWritePolicy | ((salesChannelId: string) => Promise<ReviewWritePolicy>);
  readonly verify: (cutOff: Date, productId: string) => Promise<PurchaseVerification>;
  readonly summaries: SummaryRecount;
  readonly now?: Date;
}

const emptyToNull = (value: string | undefined, current: string | null): string | null =>
  value === undefined ? current : value === '' ? null : value;

export function updateReviewCommand(input: UpdateReviewInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  let previous: { status: ProductReviewStatus; verified: boolean } | null = null;
  return {
    action: PRODUCT_REVIEW_UPDATE_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async ({ em }) => {
      const tx = em as EntityManager;
      await lockAuthorWrites(tx, input.author.customerAccountId);
      const review = await ownReviewOrRefuse(tx, input.author, input.reviewId);
      if (review.version !== input.expectedVersion) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The review was changed since it was read.', {
          currentVersion: review.version,
        });
      }
      const content = {
        rating: input.changes.rating ?? review.rating,
        // A null column may hydrate as `undefined`: both are "none" here.
        title: emptyToNull(input.changes.title, review.title ?? null),
        body: emptyToNull(input.changes.body, review.body ?? null),
        displayName: emptyToNull(input.changes.displayName, review.displayName ?? null),
        replyBody: review.replyBody ?? null,
      };
      const changedFields = changedFieldsOf(
        { rating: review.rating, title: review.title ?? null, body: review.body ?? null, displayName: review.displayName ?? null, replyBody: review.replyBody ?? null },
        content,
      );
      // An edit that changes nothing is no write: nothing moves, and nothing is counted.
      if (changedFields.length === 0) return { result: review, skipAudit: true };

      await admitAuthorWrite(tx, input.author.customerAccountId, now);
      const before = snapshotProductReview(review);
      previous = { status: review.status, verified: review.verified };
      const policy = typeof input.policy === 'function' ? await input.policy(review.salesChannelId) : input.policy;
      const verification = await input.verify(now, review.productId);
      review.rating = content.rating;
      review.title = content.title;
      review.body = content.body;
      review.displayName = content.displayName;
      applyVerification(review, verification, now);
      const status = decideInitialStatus({
        mode: policy.moderationMode,
        verified: verification.verified,
        held: isHeldForModeration(review, policy.blockedTerms),
      });
      if (status !== review.status) {
        review.status = status;
        review.statusChangedAt = now;
        review.rejectionReason = null;
        review.moderatedByAdminUserId = null;
      }
      // The author's words replace the shop's redaction (FR-027).
      review.redactedAt = null;
      review.redactedByAdminUserId = null;
      review.redactionReason = null;
      review.authoredAt = now;
      review.updatedAt = now;
      review.version += 1;
      recordAuthorWrite(tx, input.author.customerAccountId, 'edit', now);
      await tx.flush();
      if (previous.status === 'approved' || review.status === 'approved') {
        await input.summaries.recomputeProduct(tx, review.productId);
      }
      return {
        result: review,
        before,
        after: { ...snapshotProductReview(review), previousStatus: previous.status, changedFields },
      };
    },
    event: (review): CommandEvent | undefined => {
      if (previous === null) return undefined;
      if (previous.status !== review.status) {
        const payload: ProductReviewStatusChangedEventV1 = { ...eventBase(review, now), from: previous.status, to: review.status };
        return { eventName: PRODUCT_REVIEW_EVENTS.STATUS_CHANGED, payload };
      }
      if (previous.verified !== review.verified) {
        const payload: ProductReviewVerificationChangedEventV1 = { ...eventBase(review, now), verified: review.verified };
        return { eventName: PRODUCT_REVIEW_EVENTS.VERIFICATION_CHANGED, payload };
      }
      return undefined;
    },
  };
}

// --- product_review.delete -------------------------------------------------------------------------

export interface DeleteReviewInput {
  readonly author: ReviewAuthor;
  readonly reviewId: string;
  readonly summaries: SummaryRecount;
  readonly now?: Date;
}

export function deleteReviewCommand(input: DeleteReviewInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  return {
    action: PRODUCT_REVIEW_DELETE_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async ({ em }) => {
      const tx = em as EntityManager;
      await lockAuthorWrites(tx, input.author.customerAccountId);
      const review = await ownReviewOrRefuse(tx, input.author, input.reviewId);
      await admitAuthorWrite(tx, input.author.customerAccountId, now);
      const before = snapshotProductReview(review);
      const wasApproved = review.status === 'approved';
      tx.remove(review);
      recordAuthorWrite(tx, input.author.customerAccountId, 'delete', now);
      await tx.flush();
      if (wasApproved) await input.summaries.recomputeProduct(tx, review.productId);
      return { result: review, before, after: null };
    },
    event: (review): CommandEvent => ({
      eventName: PRODUCT_REVIEW_EVENTS.DELETED,
      payload: eventBase(review, now),
    }),
  };
}
