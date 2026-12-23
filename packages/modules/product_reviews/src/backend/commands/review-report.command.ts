import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type ProductReviewReportReason } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ProductReviewReport } from '../entities/product-review-report.entity.js';
import { primaryLanguage } from '../services/rating-summary.service.js';
import type { ReviewAuthor } from './review-submission.command.js';

/**
 * `product_review.report` — a signed-in shopper reports a review as abusive (`specs/215-product-reviews/`
 * User Story 5; FR-040, FR-041; data-model §2).
 *
 * **Reach.** The review is another customer's row, which the reporter's tenant filter hides, so it is
 * read by id in SQL, under a row lock: the same lock an operator's decision and an author's edit take
 * after their own, so a report never lands on a review that a concurrent rejection has just closed. It
 * is reported only while the shopper can see it: approved, written on a channel of the request
 * channel's pool, in the page language under `page_language`, of a product available to them. Anything
 * else answers like a missing review. The report itself is the reporter's row, written through the ORM.
 *
 * **Once.** One report per shopper and review, whatever became of it: a repeat writes nothing and
 * records nothing. A report hides nothing and moves no version: the review stays public, and an
 * author's or operator's next write is not refused because somebody reported it.
 *
 * **Audit.** Ids, the reason code and the count; never the reporter, who is not shown to anyone.
 */

export const PRODUCT_REVIEW_REPORT_ACTION = 'product_review.report';

export interface ReportReviewInput {
  /** The shopper reporting, as the session says. */
  readonly reporter: ReviewAuthor;
  readonly reviewId: string;
  readonly reason: ProductReviewReportReason;
  /** The request channel's pool. */
  readonly channelIds: readonly string[];
  /** The page language's primary subtag under `page_language`; null shows every language. */
  readonly language: string | null;
  /** Whether the reviewed product is available to the shopper on the request channel. */
  readonly isAvailable: (productId: string) => Promise<boolean>;
  readonly now?: Date;
}

export interface ReportOutcome {
  /** False for a shopper who had reported the review already. */
  readonly created: boolean;
}

interface ReviewRow {
  id: string;
  product_id: string;
  sales_channel_id: string;
  language: string;
  status: string;
  customer_account_id: string | null;
  open_report_count: number;
}

const notFound = () => new HttpError(404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND, 'Product review not found.');

export function reportReviewCommand(input: ReportReviewInput): Command<ReportOutcome> {
  const now = input.now ?? new Date();
  return {
    action: PRODUCT_REVIEW_REPORT_ACTION,
    objectType: 'product_review',
    objectId: input.reviewId,
    run: async ({ em }) => {
      const tx = em as EntityManager;
      const [review] = (await tx.execute(
        `select "id", "product_id", "sales_channel_id", "language", "status", "customer_account_id", "open_report_count"
           from "product_reviews" where "id" = ? for update`,
        [input.reviewId],
      )) as ReviewRow[];
      const visible =
        review !== undefined &&
        review.status === 'approved' &&
        input.channelIds.includes(review.sales_channel_id) &&
        (input.language === null || primaryLanguage(review.language) === input.language) &&
        (await input.isAvailable(review.product_id));
      if (!visible) throw notFound();
      if (review.customer_account_id === input.reporter.customerAccountId) {
        throw new HttpError(422, ERROR_CODES.PRODUCT_REVIEW_OWN_REVIEW, 'You cannot report your own review.');
      }

      const [earlier] = (await tx.execute(
        `select "id" from "product_review_reports" where "product_review_id" = ? and "customer_account_id" = ?`,
        [review.id, input.reporter.customerAccountId],
      )) as Array<{ id: string }>;
      if (earlier) return { result: { created: false }, skipAudit: true };

      tx.persist(
        tx.create(ProductReviewReport, {
          productReviewId: review.id,
          customerAccountId: input.reporter.customerAccountId,
          organizationId: input.reporter.organizationId,
          reason: input.reason,
          status: 'open',
          createdAt: now,
        }),
      );
      await tx.flush();
      await tx.execute(`update "product_reviews" set "open_report_count" = "open_report_count" + 1 where "id" = ?`, [review.id], 'run');

      const state = { id: review.id, productId: review.product_id, salesChannelId: review.sales_channel_id };
      return {
        result: { created: true },
        before: { ...state, openReportCount: review.open_report_count },
        after: { ...state, openReportCount: review.open_report_count + 1, reportReason: input.reason },
      };
    },
  };
}
