import { randomUUID } from 'node:crypto';
import { raw } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewAuthorWrite } from '../entities/product-review-author-write.entity.js';
import { ProductReviewReport } from '../entities/product-review-report.entity.js';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';

export const PRODUCT_REVIEW_RETENTION_PRUNE_ACTION = 'product_review.retention_prune';

const DAY = 24 * 60 * 60 * 1000;

/** A resolved report is deleted this long after its resolution (research R-30). */
export const RESOLVED_REPORT_RETENTION_MS = 180 * DAY;
/** A rejected review's internal note is cleared this long after the rejection. */
export const INTERNAL_NOTE_RETENTION_MS = 365 * DAY;
/** A review request is deleted this long after it was sent or closed. The consent is not here to delete. */
export const CLOSED_REQUEST_RETENTION_MS = 180 * DAY;
/** The author's rate limit looks back one day, and the log is kept no longer. */
export const AUTHOR_WRITE_RETENTION_MS = DAY;

export interface RetentionPruneResult {
  readonly reports: number;
  readonly internalNotes: number;
  readonly authorWrites: number;
  readonly requests: number;
}

/** The conditions, as of `now`; the probe and the Command read the same ones. */
export function retentionCutoffs(now: Date) {
  return {
    reportsResolvedBefore: new Date(now.getTime() - RESOLVED_REPORT_RETENTION_MS),
    rejectedBefore: new Date(now.getTime() - INTERNAL_NOTE_RETENTION_MS),
    requestsClosedBefore: new Date(now.getTime() - CLOSED_REQUEST_RETENTION_MS),
    writtenBefore: new Date(now.getTime() - AUTHOR_WRITE_RETENTION_MS),
  };
}

/**
 * `product_review.retention_prune` — what the module keeps for a limited time
 * (`specs/215-product-reviews/` research R-30): resolved reports, the internal note of a rejected
 * review, sent and closed review requests, and the log of author writes. The rejected review and its reason code stay, so the counts
 * of rejections per rating stay true. One entry per run, counts only.
 */
export function pruneRetainedDataCommand(now: Date): Command<RetentionPruneResult> {
  const cutoffs = retentionCutoffs(now);
  return {
    action: PRODUCT_REVIEW_RETENTION_PRUNE_ACTION,
    objectType: 'product_review',
    objectId: randomUUID(),
    run: async ({ em }) => {
      const reports = await em.nativeDelete(ProductReviewReport, {
        status: { $ne: 'open' },
        resolvedAt: { $lt: cutoffs.reportsResolvedBefore },
      });
      // A cleared note is a change of the review like any other: the version moves, so a screen that
      // read the note before it was cleared cannot write it back with a stale `expectedVersion`.
      const internalNotes = await em.nativeUpdate(
        ProductReview,
        { status: 'rejected', internalNote: { $ne: null }, statusChangedAt: { $lt: cutoffs.rejectedBefore } },
        // `raw` is typed as possibly empty; the fragment here always is one.
        { internalNote: null, version: raw('"version" + 1') as unknown as number, updatedAt: new Date() },
      );
      const authorWrites = await em.nativeDelete(ProductReviewAuthorWrite, { at: { $lt: cutoffs.writtenBefore } });
      // The row's last change is the day it was sent or closed.
      const requests = await em.nativeDelete(ProductReviewRequest, {
        status: { $ne: 'scheduled' },
        updatedAt: { $lt: cutoffs.requestsClosedBefore },
      });
      const result: RetentionPruneResult = { reports, internalNotes, authorWrites, requests };
      if (reports + internalNotes + authorWrites + requests === 0) return { result, skipAudit: true };
      return { result, before: null, after: { ...result } };
    },
  };
}
