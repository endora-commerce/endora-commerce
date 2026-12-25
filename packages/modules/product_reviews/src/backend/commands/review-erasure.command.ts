import { randomUUID } from 'node:crypto';
import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandContext, ErasureGrant } from '@endora-commerce/platform/commands';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewAuthorWrite } from '../entities/product-review-author-write.entity.js';
import { ProductReviewReport } from '../entities/product-review-report.entity.js';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';
import { lockAuthorWrites } from './review-submission.command.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const PRODUCT_REVIEW_ERASE_PERSONAL_DATA_ACTION = 'product_review.erase_personal_data';

/** What one erasure touched: the products whose public reviews now show no name. */
export interface ReviewErasureResult {
  readonly reviews: number;
  readonly reports: number;
  readonly requests: number;
  readonly productIds: readonly string[];
}

/**
 * `product_review.erase_personal_data` — an anonymised account's name leaves its reviews, and its
 * reports, review requests and rate-limit log go (`specs/215-product-reviews/` FR-070, research R-15).
 *
 * The rating, the text, the status and the verification marker stay: the review remains, by an
 * anonymous customer. The verifying order's id goes with the attribution, because an order names its
 * buyer. Nothing a rating summary counts changes, so no summary is recounted.
 *
 * It takes the lock the author's writes and the re-check of a purchase take, and then the rows
 * themselves (`for update`, by id). So a re-check that is about to store an order either commits first
 * and is erased here, or finds the author gone and writes nothing. Two erasures of one account — the
 * event's and the maintenance run's — meet at the same lock, and the second records nothing.
 *
 * The entry holds counts, and its `objectId` is an id of this run: the account's id in the audit log
 * would keep the link the erasure removes.
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13): it carries the grant this module
 * received from `ctx.erasureGrant`, without which the bus refuses it.
 */
export function eraseReviewPersonalDataCommand(
  customerAccountId: string,
  erasure: ErasureGrant,
): Command<ReviewErasureResult> {
  return {
    action: PRODUCT_REVIEW_ERASE_PERSONAL_DATA_ACTION,
    objectType: 'product_review',
    objectId: randomUUID(),
    erasure,
    run: async ({ em }) => {
      await lockAuthorWrites(em as EntityManager, customerAccountId);
      const reviews = await (em as EntityManager).find(
        ProductReview,
        { customerAccountId },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true, orderBy: { id: 'asc' } },
      );
      const reports = await em.find(
        ProductReviewReport,
        { customerAccountId },
        { fields: ['id', 'productReviewId', 'status'] },
      );
      const authorWrites = await em.nativeDelete(ProductReviewAuthorWrite, { customerAccountId });
      // A consent is `customer_accounts`' own to delete, in the step that anonymised the account.
      const requests = await em.nativeDelete(ProductReviewRequest, { customerAccountId });
      const result: ReviewErasureResult = {
        reviews: reviews.length,
        reports: reports.length,
        requests,
        productIds: [...new Set(reviews.map((review) => review.productId))].sort(),
      };
      // Through the ORM's flush, where the platform sees a write of an organisation reference. One
      // account holds at most one review per product, so the set is small.
      for (const review of reviews) {
        review.customerAccountId = null;
        review.organizationId = null;
        review.displayName = null;
        review.verifiedOrderId = null;
      }
      await em.flush();
      if (reports.length > 0) {
        await em.nativeDelete(ProductReviewReport, { customerAccountId });
        const reported = reports.filter((report) => report.status === 'open').map((report) => report.productReviewId);
        await recountOpenReports(em, reported);
      }
      if (reviews.length === 0 && reports.length === 0 && requests === 0 && authorWrites === 0) return { result, skipAudit: true };
      return { result, before: null, after: { reviews: reviews.length, reports: reports.length, requests } };
    },
  };
}

/** Set `open_report_count` of the reviews back to the number of their open reports. */
async function recountOpenReports(em: CommandContext['em'], reviewIds: readonly string[]): Promise<void> {
  if (reviewIds.length === 0) return;
  await em.getConnection().execute(
    `update "product_reviews" as "r"
        set "open_report_count" = (
          select count(*)::int from "product_review_reports" as "p"
           where "p"."product_review_id" = "r"."id" and "p"."status" = 'open')
      where "r"."id" = any(?::uuid[])`,
    [`{${[...new Set(reviewIds)].join(',')}}`],
    'all',
    em.getTransactionContext(),
  );
}
