import type { EntityManager } from '@mikro-orm/postgresql';
import { PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS, type CustomerAccountReadPort } from '@endora-commerce/contracts';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import type { StorefrontRevalidator } from '@endora-commerce/platform/http';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { eraseReviewPersonalDataCommand } from '../commands/review-erasure.command.js';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewAuthorWrite } from '../entities/product-review-author-write.entity.js';
import { ProductReviewReport } from '../entities/product-review-report.entity.js';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';

/**
 * When an anonymised account's reviews lose its name (`specs/215-product-reviews/` FR-070, research
 * R-15): at once, from `customer_account.anonymized.v1`; and in the daily maintenance run, for the
 * accounts anonymised while this module was off and its subscriber heard nothing.
 *
 * The run erases only an account that says it is anonymised. One that no longer resolves is left
 * alone: absence is not an erasure, and a review keeps no more about it than its own text.
 */

export const PRODUCT_REVIEWS_ERASE_FOR_ACCOUNT_REASON =
  'product_reviews: erase the personal data of an anonymised customer account';
export const RECONCILE_PAGE = 500;

export interface ReviewErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findByIds'>;
  readonly revalidator: Pick<StorefrontRevalidator, 'revalidate'>;
  /** The grant of `product_review.erase_personal_data`, from `ctx.erasureGrant`. */
  readonly erasure: ErasureGrant;
}

export class ReviewErasureService {
  constructor(private readonly deps: ReviewErasureServiceDeps) {}

  /** The event's body, in the system scope: there is no request behind it. */
  eraseForAccount(customerAccountId: string): Promise<number> {
    return withSystemScope(PRODUCT_REVIEWS_ERASE_FOR_ACCOUNT_REASON, () => this.#erase(customerAccountId));
  }

  /** Whether any row names an account — yes or no, so the run can ask outside a scope. */
  async hasWork(): Promise<boolean> {
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(
        `select exists (select 1 from "product_reviews" where "customer_account_id" is not null)
             or exists (select 1 from "product_review_reports")
             or exists (select 1 from "product_review_requests")
             or exists (select 1 from "product_review_author_writes") as "any"`,
      )) as Array<{ any: boolean }>;
    return rows[0]?.any === true;
  }

  /** One reconciliation, in the maintenance run's system scope. Answers how many reviews lost a name. */
  async reconcile(): Promise<number> {
    let erased = 0;
    let after: string | null = null;
    for (;;) {
      const page = await this.#accounts(after);
      if (page.length === 0) break;
      after = page[page.length - 1]!;
      const known = await this.deps.customerAccounts.findByIds(page);
      const anonymised = new Set(known.filter((account) => account.anonymizedAt != null).map((account) => account.id));
      for (const id of page) if (anonymised.has(id)) erased += await this.#erase(id);
      if (page.length < RECONCILE_PAGE) break;
    }
    return erased;
  }

  async #erase(customerAccountId: string): Promise<number> {
    // A cheap look first: most anonymised accounts never wrote a review.
    const em = this.deps.emFactory();
    const pending =
      (await em.count(ProductReview, { customerAccountId })) +
      (await em.count(ProductReviewReport, { customerAccountId })) +
      (await em.count(ProductReviewRequest, { customerAccountId })) +
      (await em.count(ProductReviewAuthorWrite, { customerAccountId }));
    if (pending === 0) return 0;
    const result = await this.deps.commandBus.run(eraseReviewPersonalDataCommand(customerAccountId, this.deps.erasure));
    // The name is on a cached product page until its tag is dropped. The summaries did not change.
    await this.deps.revalidator.revalidate(result.productIds.map(PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS.product));
    return result.reviews;
  }

  /** The next page of accounts named by a review, a report, a review request or an author write, in id order. */
  async #accounts(after: string | null): Promise<string[]> {
    const branch = (table: string): string =>
      `(select distinct "customer_account_id" from "${table}"
         where "customer_account_id" is not null ${after === null ? '' : 'and "customer_account_id" > ?'}
         order by 1 limit ${RECONCILE_PAGE})`;
    const tables = ['product_reviews', 'product_review_reports', 'product_review_requests', 'product_review_author_writes'];
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(
        `select "customer_account_id" as "id" from (
           ${tables.map(branch).join(' union ')}
         ) as "named" order by 1 limit ${RECONCILE_PAGE}`,
        after === null ? [] : tables.map(() => after),
      )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }
}
