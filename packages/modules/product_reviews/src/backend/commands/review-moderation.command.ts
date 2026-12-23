import { randomUUID } from 'node:crypto';
import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  PRODUCT_REVIEW_EVENTS,
  type ProductReviewDeletedEventV1,
  type ProductReviewRejectionReason,
  type ProductReviewStatus,
  type ProductReviewStatusChangedEventV1,
} from '@endora-commerce/contracts';
import type { Command, CommandContext, CommandEvent } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ProductReview } from '../entities/product-review.entity.js';
import { snapshotProductReview } from './product-review-audit-state.js';

/**
 * The operator's Commands (`specs/215-product-reviews/` contracts/admin-api.md; FR-021 – FR-024):
 * approve, reject, reply set and remove, dismiss reports, and remove.
 *
 * **Locks.** Each reads the review under a row lock (`select … for update`, refreshed) before it
 * compares anything, so the version compared is the one the write replaces, whoever wrote last. An
 * operator takes the row lock and then, when the approved set changes, the product's summary lock
 * (`rating-summary.service.ts`). An author takes the account lock, then the row, then the summary. No
 * Command takes them in another order, so no two can wait on each other in a cycle.
 *
 * **Reach.** The review is found by id only, through the ORM: the tenant filter decides whether a
 * scoped operator reaches it, and an unreached review answers like a missing one (Principle XI). The
 * caller has already checked the product's visibility (spec 202). A review's reports are the
 * **reporters'** rows, under the reporters' organisations, so they are closed by the review's id in
 * SQL, as the erasure recounts them: the operator reached the review, and the reports are about it.
 *
 * **Audit.** Names only (`product-review-audit-state.ts`): never the rating, a text, the note or the
 * reply. A Command that changes nothing records nothing and emits nothing.
 */

export const PRODUCT_REVIEW_APPROVE_ACTION = 'product_review.approve';
export const PRODUCT_REVIEW_REJECT_ACTION = 'product_review.reject';
export const PRODUCT_REVIEW_REPLY_SET_ACTION = 'product_review.reply_set';
export const PRODUCT_REVIEW_REPLY_REMOVE_ACTION = 'product_review.reply_remove';
export const PRODUCT_REVIEW_REPORTS_DISMISS_ACTION = 'product_review.reports_dismiss';
export const PRODUCT_REVIEW_REMOVE_ACTION = 'product_review.remove';

interface SummaryRecount {
  recomputeProduct(em: EntityManager, productId: string): Promise<void>;
}

/** The review under a row lock, or the refusal a missing or unreached one answers. */
export async function lockedReviewOrRefuse(em: EntityManager, reviewId: string): Promise<ProductReview> {
  const review = await em.findOne(ProductReview, { id: reviewId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
  if (!review) throw new HttpError(404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND, 'Product review not found.');
  return review;
}

/** Refuses a write whose version is stale. No version named (one bulk id) compares nothing. */
export function assertVersion(review: ProductReview, expectedVersion: number | undefined): void {
  if (expectedVersion === undefined || review.version === expectedVersion) return;
  throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The review was changed since it was read.', {
    currentVersion: review.version,
  });
}

export function reviewEventBase(review: ProductReview, now: Date) {
  return {
    eventId: randomUUID(),
    occurredAt: now.toISOString(),
    reviewId: review.id,
    productId: review.productId,
    salesChannelId: review.salesChannelId,
  };
}

function operatorOf(ctx: CommandContext): string | null {
  return ctx.actor.actorAdminUserId;
}

/** Sets the review's open reports to `status`; answers how many there were. */
async function resolveOpenReports(
  em: EntityManager,
  reviewId: string,
  status: 'closed' | 'dismissed',
  at: Date,
  operator: string | null,
): Promise<number> {
  const result = (await em.getConnection().execute(
    `update "product_review_reports"
        set "status" = '${status}', "resolved_at" = ?, "resolved_by_admin_user_id" = ?
      where "product_review_id" = ? and "status" = 'open'`,
    [at, operator, reviewId],
    'run',
    em.getTransactionContext(),
  )) as { affectedRows?: number };
  return result.affectedRows ?? 0;
}

function statusChanged(review: ProductReview, from: ProductReviewStatus, now: Date): CommandEvent {
  const payload: ProductReviewStatusChangedEventV1 = { ...reviewEventBase(review, now), from, to: review.status };
  return { eventName: PRODUCT_REVIEW_EVENTS.STATUS_CHANGED, payload };
}

// --- product_review.approve ------------------------------------------------------------------------

export interface ApproveReviewInput {
  readonly reviewId: string;
  /** Omitted for one id of a bulk request: each is decided on the row as it is. */
  readonly expectedVersion?: number | undefined;
  readonly summaries: SummaryRecount;
  readonly now?: Date;
}

export function approveReviewCommand(input: ApproveReviewInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  let previous: ProductReviewStatus | null = null;
  return {
    action: PRODUCT_REVIEW_APPROVE_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async (ctx) => {
      const tx = ctx.em as EntityManager;
      const review = await lockedReviewOrRefuse(tx, input.reviewId);
      // Approving an approved review is the answer the operator asked for, whatever they read.
      if (review.status === 'approved') return { result: review, skipAudit: true };
      assertVersion(review, input.expectedVersion);
      const before = snapshotProductReview(review);
      previous = review.status;
      review.status = 'approved';
      review.rejectionReason = null;
      review.moderatedByAdminUserId = operatorOf(ctx);
      review.statusChangedAt = now;
      review.updatedAt = now;
      review.version += 1;
      await tx.flush();
      await input.summaries.recomputeProduct(tx, review.productId);
      return { result: review, before, after: { ...snapshotProductReview(review), previousStatus: previous } };
    },
    event: (review) => (previous === null ? undefined : statusChanged(review, previous, now)),
  };
}

// --- product_review.reject -------------------------------------------------------------------------

export interface RejectReviewInput {
  readonly reviewId: string;
  readonly expectedVersion?: number | undefined;
  readonly reason: ProductReviewRejectionReason;
  readonly internalNote?: string | undefined;
  readonly summaries: SummaryRecount;
  readonly now?: Date;
}

/** `other` says nothing by itself, so it needs a note (FR-021). Asked before anything is read. */
export function assertRejectionNote(reason: ProductReviewRejectionReason, internalNote: string | undefined): void {
  if (reason !== 'other' || (internalNote ?? '').trim() !== '') return;
  throw new HttpError(422, ERROR_CODES.PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED, 'A rejection for another reason needs an internal note.');
}

export function rejectReviewCommand(input: RejectReviewInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  let previous: ProductReviewStatus | null = null;
  return {
    action: PRODUCT_REVIEW_REJECT_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async (ctx) => {
      assertRejectionNote(input.reason, input.internalNote);
      const tx = ctx.em as EntityManager;
      const review = await lockedReviewOrRefuse(tx, input.reviewId);
      if (review.status === 'rejected') {
        throw new HttpError(422, ERROR_CODES.PRODUCT_REVIEW_INVALID_TRANSITION, 'The review is already rejected.');
      }
      assertVersion(review, input.expectedVersion);
      const before = snapshotProductReview(review);
      const note = input.internalNote?.trim() || null;
      const changedFields = (review.internalNote ?? null) === note ? [] : ['internalNote'];
      previous = review.status;
      const operator = operatorOf(ctx);
      const reports = await resolveOpenReports(tx, review.id, 'closed', now, operator);
      review.status = 'rejected';
      review.rejectionReason = input.reason;
      review.internalNote = note;
      review.moderatedByAdminUserId = operator;
      review.openReportCount = 0;
      review.statusChangedAt = now;
      review.updatedAt = now;
      review.version += 1;
      await tx.flush();
      if (previous === 'approved') await input.summaries.recomputeProduct(tx, review.productId);
      return {
        result: review,
        before,
        after: { ...snapshotProductReview(review), previousStatus: previous, reports, changedFields },
      };
    },
    event: (review) => (previous === null ? undefined : statusChanged(review, previous, now)),
  };
}

// --- product_review.reply_set / product_review.reply_remove ---------------------------------------

export interface SetReplyInput {
  readonly reviewId: string;
  readonly body: string;
  readonly now?: Date;
}

/**
 * The shop's one public reply (FR-021). No event: nothing subscribes to a reply but the storefront's
 * cache, which the admin service drops after the run (contracts/admin-api.md).
 */
export function setReplyCommand(input: SetReplyInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  return {
    action: PRODUCT_REVIEW_REPLY_SET_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async (ctx) => {
      const tx = ctx.em as EntityManager;
      const review = await lockedReviewOrRefuse(tx, input.reviewId);
      if ((review.replyBody ?? null) === input.body) return { result: review, skipAudit: true };
      const before = snapshotProductReview(review);
      review.replyBody = input.body;
      review.replyAdminUserId = operatorOf(ctx);
      review.repliedAt = review.repliedAt ?? now;
      review.replyUpdatedAt = now;
      review.updatedAt = now;
      review.version += 1;
      await tx.flush();
      return { result: review, before, after: { ...snapshotProductReview(review), changedFields: ['reply'] } };
    },
  };
}

export interface RemoveReplyInput {
  readonly reviewId: string;
  readonly now?: Date;
}

export function removeReplyCommand(input: RemoveReplyInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  return {
    action: PRODUCT_REVIEW_REPLY_REMOVE_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async (ctx) => {
      const tx = ctx.em as EntityManager;
      const review = await lockedReviewOrRefuse(tx, input.reviewId);
      if ((review.replyBody ?? null) === null) return { result: review, skipAudit: true };
      const before = snapshotProductReview(review);
      review.replyBody = null;
      review.replyAdminUserId = null;
      review.repliedAt = null;
      review.replyUpdatedAt = null;
      review.updatedAt = now;
      review.version += 1;
      await tx.flush();
      return { result: review, before, after: { ...snapshotProductReview(review), changedFields: ['reply'] } };
    },
  };
}

// --- product_review.reports_dismiss ----------------------------------------------------------------

export interface DismissReportsInput {
  readonly reviewId: string;
  readonly now?: Date;
}

/** The reports were unfounded: the review stays as it is (FR-021). */
export function dismissReportsCommand(input: DismissReportsInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  return {
    action: PRODUCT_REVIEW_REPORTS_DISMISS_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async (ctx) => {
      const tx = ctx.em as EntityManager;
      const review = await lockedReviewOrRefuse(tx, input.reviewId);
      const before = snapshotProductReview(review);
      const reports = await resolveOpenReports(tx, review.id, 'dismissed', now, operatorOf(ctx));
      if (reports === 0 && review.openReportCount === 0) return { result: review, skipAudit: true };
      review.openReportCount = 0;
      review.updatedAt = now;
      review.version += 1;
      await tx.flush();
      return { result: review, before, after: { ...snapshotProductReview(review), reports } };
    },
  };
}

// --- product_review.remove -------------------------------------------------------------------------

export interface RemoveReviewInput {
  readonly reviewId: string;
  readonly summaries: SummaryRecount;
  readonly now?: Date;
}

/** Final (FR-023): the review and its reports go. */
export function removeReviewCommand(input: RemoveReviewInput): Command<ProductReview> {
  const now = input.now ?? new Date();
  return {
    action: PRODUCT_REVIEW_REMOVE_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async (ctx) => {
      const tx = ctx.em as EntityManager;
      const review = await lockedReviewOrRefuse(tx, input.reviewId);
      const before = snapshotProductReview(review);
      const wasApproved = review.status === 'approved';
      tx.remove(review);
      await tx.flush();
      if (wasApproved) await input.summaries.recomputeProduct(tx, review.productId);
      return { result: review, before, after: null };
    },
    event: (review): CommandEvent => {
      const payload: ProductReviewDeletedEventV1 = reviewEventBase(review, now);
      return { eventName: PRODUCT_REVIEW_EVENTS.DELETED, payload };
    },
  };
}
