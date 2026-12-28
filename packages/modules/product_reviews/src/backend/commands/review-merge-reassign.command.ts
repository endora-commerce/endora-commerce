import type { MergeStepInput } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewReport } from '../entities/product-review-report.entity.js';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';

export const PRODUCT_REVIEW_MERGE_REASSIGN_ACTION = 'product_review.merge_reassign';

/**
 * `product_review.merge_reassign` (`specs/192-organization-merge/`, `contracts/merge-participant.md`
 * §2) — one batch of this module's part of an Organization merge: at most `batchSize` rows still
 * naming the loser are re-pointed to the survivor, the reviews first, then the reports and the review
 * requests.
 * Re-pointing consumes the loser side, so a re-run finds only what is left.
 *
 * Irreversible, no event: the public answer holds no organisation. The audit names the survivor and
 * records ids only.
 */
export function makeReviewMergeReassignCommand(input: MergeStepInput): Command<{ readonly moved: number }> {
  return {
    action: PRODUCT_REVIEW_MERGE_REASSIGN_ACTION,
    objectType: input.hostType,
    objectId: input.survivorId,
    run: async ({ em }) => {
      const limit = Math.max(1, input.batchSize);
      const loser = { organizationId: input.loserId };
      const reviews = await em.find(ProductReview, loser, { orderBy: { id: 'asc' }, limit });
      const left = limit - reviews.length;
      const reports = left > 0 ? await em.find(ProductReviewReport, loser, { orderBy: { id: 'asc' }, limit: left }) : [];
      const last = left - reports.length;
      const requests = last > 0 ? await em.find(ProductReviewRequest, loser, { orderBy: { id: 'asc' }, limit: last }) : [];
      const rows = [...reviews, ...reports, ...requests];
      if (rows.length === 0) return { result: { moved: 0 }, skipAudit: true };
      for (const row of rows) row.organizationId = input.survivorId;
      await em.flush();

      return {
        result: { moved: rows.length },
        before: null,
        after: {
          mergeId: input.mergeId,
          loserId: input.loserId,
          moved: rows.length,
          ids: rows.map((row) => row.id),
        },
      };
    },
  };
}
