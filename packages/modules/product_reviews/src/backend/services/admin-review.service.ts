import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  visibilityPredicateClause,
  type AdminProductVisibilityScope,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CustomerAccountReadPort,
  type DegradingAdminProductVisibility,
  type OrderReadPort,
  type ProductReviewAdminDetail,
  type ProductReviewAdminListQuery,
  type ProductReviewAdminListResponse,
  type ProductReviewAdminRow,
  type ProductReviewAdminSummariesResponse,
  type ProductReviewBulkModerateInput,
  type ProductReviewBulkModerateResponse,
  type ProductReviewRedactInput,
  type ProductReviewRejectInput,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { orgScopeSql } from '@endora-commerce/platform/tenancy';
import {
  approveReviewCommand,
  assertRejectionNote,
  dismissReportsCommand,
  rejectReviewCommand,
  removeReplyCommand,
  removeReviewCommand,
  setReplyCommand,
} from '../commands/review-moderation.command.js';
import { redactReviewCommand } from '../commands/review-redaction.command.js';
import { ProductReview } from '../entities/product-review.entity.js';
import { toPublicReview } from './public-review-read.service.js';
import type { RatingSummaryService } from './rating-summary.service.js';
import type { ProductReviewsRevalidation } from './storefront-revalidation.js';

/**
 * The operator's side of reviews (`specs/215-product-reviews/` contracts/admin-api.md; FR-020 –
 * FR-028).
 *
 * **Reach.** Everything runs in the administrator's own request context. The ORM's tenant filter
 * decides which reviews an operator reaches; the list's and the summaries' SQL adds the same
 * constraint through `orgScopeSql` (Principle XI). Product visibility (spec 202) narrows on top, through
 * the `degrades-without` shell: absent, nobody is narrowed and the port is never resolved.
 *
 * **Writes.** One Command per review, its reach and its product's visibility checked first; an
 * unreached review answers exactly like a missing one. A bulk request runs one Command per id, and a
 * refusal of one is reported for that id; anything that is not a refusal is not swallowed.
 *
 * **The verifying order.** Answered only when `orderReadPort`, asked in this same request context,
 * returns it: a review can be verified by an order of an organisation the operator does not reach.
 */

export interface AdminReviewDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly summaries: RatingSummaryService;
  readonly visibility: DegradingAdminProductVisibility;
  readonly products: () => Pick<CatalogProductReadPort, 'findByIds'>;
  readonly availability: () => Pick<CatalogProductAvailabilityPort, 'effectiveTexts'>;
  readonly customerAccounts: () => Pick<CustomerAccountReadPort, 'findByIds'>;
  readonly orders: () => Pick<OrderReadPort, 'findByIds'>;
  readonly permissions: () => AdminPermissionCheck;
  readonly revalidation: Pick<ProductReviewsRevalidation, 'products'>;
}

/** `admin_roles`' answer to whether an administrator holds a code. */
export interface AdminPermissionCheck {
  hasPermission(adminUserId: string, permission: string): Promise<boolean>;
}

/** The administrator a request is made by. */
export interface AdminCaller {
  readonly adminUserId: string;
}

const notFound = () => new HttpError(404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND, 'Product review not found.');

interface Sql {
  sql: string;
  params: unknown[];
}

const SORTS: Record<ProductReviewAdminListQuery['sort'], string> = {
  oldest: `"pr"."created_at" asc, "pr"."id" asc`,
  newest: `"pr"."created_at" desc, "pr"."id" desc`,
  rating_asc: `"pr"."rating" asc, "pr"."created_at" desc, "pr"."id" desc`,
  rating_desc: `"pr"."rating" desc, "pr"."created_at" desc, "pr"."id" desc`,
  reports_desc: `"pr"."open_report_count" desc, "pr"."created_at" asc, "pr"."id" asc`,
};

const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (char) => `\\${char}`);

const iso = (value: Date | string | null | undefined): string | null => (value == null ? null : new Date(value).toISOString());

export class AdminReviewService {
  constructor(private readonly deps: AdminReviewDeps) {}

  // --- reads ---------------------------------------------------------------------------------------

  async list(caller: AdminCaller, query: ProductReviewAdminListQuery): Promise<ProductReviewAdminListResponse> {
    const scope = await this.deps.visibility.scopeFor(caller.adminUserId);
    const reach = this.reach(scope);
    const empty = { reviews: [], page: query.page, pageSize: query.pageSize, total: 0, pageCount: 0, oldestPendingAt: null };
    if (reach === null) return empty;
    const filters = this.filters(query);
    const where = (status: Sql | null): Sql => {
      const parts = [reach, ...filters, ...(status ? [status] : [])];
      return { sql: parts.map((part) => `(${part.sql})`).join(' and '), params: parts.flatMap((part) => part.params) };
    };
    const byStatus: Sql | null = query.status === 'all' ? null : { sql: `"pr"."status" = ?`, params: [query.status] };
    const listed = where(byStatus);
    const pending = where({ sql: `"pr"."status" = 'pending'`, params: [] });
    const em = this.deps.emFactory();
    const connection = em.getConnection();
    const [ids, [counted], [oldest]] = await Promise.all([
      connection.execute<Array<{ id: string }>>(
        `select "pr"."id" from "product_reviews" as "pr" where ${listed.sql} order by ${SORTS[query.sort]} limit ? offset ?`,
        [...listed.params, query.pageSize, (query.page - 1) * query.pageSize],
      ),
      connection.execute<Array<{ total: number }>>(`select count(*)::int as "total" from "product_reviews" as "pr" where ${listed.sql}`, listed.params),
      connection.execute<Array<{ oldest: Date | null }>>(
        `select min("pr"."status_changed_at") as "oldest" from "product_reviews" as "pr" where ${pending.sql}`,
        pending.params,
      ),
    ]);
    const reviews = await em.find(ProductReview, { id: { $in: ids.map((row) => row.id) } });
    const order = new Map(ids.map((row, index) => [row.id, index]));
    reviews.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const total = counted?.total ?? 0;
    return {
      reviews: await this.toRows(caller, reviews),
      page: query.page,
      pageSize: query.pageSize,
      total,
      pageCount: Math.ceil(total / query.pageSize),
      oldestPendingAt: iso(oldest?.oldest),
    };
  }

  async detail(caller: AdminCaller, reviewId: string): Promise<ProductReviewAdminDetail> {
    const review = await this.reachable(caller, reviewId);
    const em = this.deps.emFactory();
    // The reports are the reporters' rows, under the reporters' organisations: read by the review the
    // operator reached, and never who reported.
    const reports = await em.getConnection().execute<Array<{ id: string; reason: string; status: string; created_at: Date }>>(
      `select "id", "reason", "status", "created_at" from "product_review_reports"
        where "product_review_id" = ? order by "created_at" desc, "id" desc`,
      [review.id],
    );
    const [row] = await this.toRows(caller, [review]);
    return {
      ...row!,
      reports: reports.map((report) => ({
        id: report.id,
        reason: report.reason as ProductReviewAdminDetail['reports'][number]['reason'],
        status: report.status as ProductReviewAdminDetail['reports'][number]['status'],
        createdAt: new Date(report.created_at).toISOString(),
      })),
    };
  }

  async summaries(caller: AdminCaller, productId: string): Promise<ProductReviewAdminSummariesResponse> {
    const scope = await this.deps.visibility.scopeFor(caller.adminUserId);
    const reach = this.reach(scope);
    if (reach === null) return { productId, channels: [] };
    const rows = await this.deps.emFactory().getConnection().execute<
      Array<{ sales_channel_id: string; status: string; rating: number; verified: boolean; count: number; oldest: Date | null }>
    >(
      `select "pr"."sales_channel_id", "pr"."status", "pr"."rating", "pr"."verified",
              count(*)::int as "count", min("pr"."status_changed_at") as "oldest"
         from "product_reviews" as "pr"
        where "pr"."product_id" = ? and (${reach.sql})
        group by 1, 2, 3, 4`,
      [productId, ...reach.params],
    );
    const channels = new Map<string, ProductReviewAdminSummariesResponse['channels'][number] & { ratingSum: number }>();
    for (const row of rows) {
      const channel =
        channels.get(row.sales_channel_id) ??
        ({
          salesChannelId: row.sales_channel_id,
          reviewCount: 0,
          averageRating: null,
          distribution: [0, 0, 0, 0, 0],
          verifiedCount: 0,
          pendingCount: 0,
          rejectedDistribution: [0, 0, 0, 0, 0],
          oldestPendingAt: null,
          ratingSum: 0,
        } as ProductReviewAdminSummariesResponse['channels'][number] & { ratingSum: number });
      channels.set(row.sales_channel_id, channel);
      const slot = row.rating - 1;
      if (row.status === 'approved') {
        channel.reviewCount += row.count;
        channel.distribution[slot]! += row.count;
        channel.ratingSum += row.rating * row.count;
        if (row.verified) channel.verifiedCount += row.count;
      } else if (row.status === 'rejected') {
        channel.rejectedDistribution[slot]! += row.count;
      } else {
        channel.pendingCount += row.count;
        const oldest = iso(row.oldest);
        if (oldest !== null && (channel.oldestPendingAt === null || oldest < channel.oldestPendingAt)) channel.oldestPendingAt = oldest;
      }
    }
    return {
      productId,
      channels: [...channels.values()]
        .map(({ ratingSum, ...channel }) => ({
          ...channel,
          averageRating: channel.reviewCount === 0 ? null : Math.round((ratingSum / channel.reviewCount) * 10) / 10,
        }))
        .sort((a, b) => a.salesChannelId.localeCompare(b.salesChannelId)),
    };
  }

  // --- writes --------------------------------------------------------------------------------------

  async approve(caller: AdminCaller, reviewId: string, expectedVersion: number): Promise<ProductReviewAdminRow> {
    await this.reachable(caller, reviewId);
    return this.row(caller, await this.deps.commandBus.run(approveReviewCommand({ reviewId, expectedVersion, summaries: this.deps.summaries })));
  }

  async reject(caller: AdminCaller, reviewId: string, input: ProductReviewRejectInput): Promise<ProductReviewAdminRow> {
    await this.reachable(caller, reviewId);
    return this.row(
      caller,
      await this.deps.commandBus.run(
        rejectReviewCommand({ reviewId, ...input, summaries: this.deps.summaries }),
      ),
    );
  }

  /**
   * One Command per id (FR-022), each at the version the operator read; a refusal is that id's,
   * anything else is the request's.
   */
  async bulk(caller: AdminCaller, input: ProductReviewBulkModerateInput): Promise<ProductReviewBulkModerateResponse> {
    if (input.action === 'reject') assertRejectionNote(input.reason!, input.internalNote);
    const reached = await this.reachableAmong(caller, input.ids.map(({ id }) => id));
    const reachable = new Set(reached.map((review) => review.id));
    const answer: ProductReviewBulkModerateResponse = { succeeded: [], failed: [] };
    for (const { id: reviewId, expectedVersion } of input.ids) {
      try {
        if (!reachable.has(reviewId.toLowerCase())) throw notFound();
        const command: Command<ProductReview> =
          input.action === 'approve'
            ? approveReviewCommand({ reviewId, expectedVersion, summaries: this.deps.summaries })
            : rejectReviewCommand({
                reviewId,
                expectedVersion,
                reason: input.reason!,
                internalNote: input.internalNote,
                summaries: this.deps.summaries,
              });
        await this.deps.commandBus.run(command);
        answer.succeeded.push(reviewId);
      } catch (error) {
        rethrowIfModuleDisabled(error);
        if (!(error instanceof HttpError) || error.statusCode >= 500) throw error;
        answer.failed.push({ id: reviewId, code: error.code });
      }
    }
    return answer;
  }

  async redact(caller: AdminCaller, reviewId: string, input: ProductReviewRedactInput): Promise<ProductReviewAdminRow> {
    await this.reachable(caller, reviewId);
    const { expectedVersion, reason, internalNote, ...changes } = input;
    return this.row(
      caller,
      await this.deps.commandBus.run(
        redactReviewCommand({ reviewId, expectedVersion, reason, internalNote, changes, summaries: this.deps.summaries }),
      ),
    );
  }

  async setReply(caller: AdminCaller, reviewId: string, body: string): Promise<ProductReviewAdminRow> {
    await this.reachable(caller, reviewId);
    const review = await this.deps.commandBus.run(setReplyCommand({ reviewId, body }));
    // A reply emits no event, and the storefront shows it.
    if (review.status === 'approved') await this.deps.revalidation.products([review.productId]);
    return this.row(caller, review);
  }

  async removeReply(caller: AdminCaller, reviewId: string): Promise<ProductReviewAdminRow> {
    await this.reachable(caller, reviewId);
    const review = await this.deps.commandBus.run(removeReplyCommand({ reviewId }));
    if (review.status === 'approved') await this.deps.revalidation.products([review.productId]);
    return this.row(caller, review);
  }

  async dismissReports(caller: AdminCaller, reviewId: string): Promise<ProductReviewAdminRow> {
    await this.reachable(caller, reviewId);
    return this.row(caller, await this.deps.commandBus.run(dismissReportsCommand({ reviewId })));
  }

  async remove(caller: AdminCaller, reviewId: string): Promise<void> {
    await this.reachable(caller, reviewId);
    await this.deps.commandBus.run(removeReviewCommand({ reviewId, summaries: this.deps.summaries }));
  }

  // --- reach ---------------------------------------------------------------------------------------

  /**
   * The review, if this operator reaches it and may see its product; else the refusal a missing one
   * answers. The product of a review never changes, so the check holds for the Command that follows.
   */
  private async reachable(caller: AdminCaller, reviewId: string): Promise<ProductReview> {
    const [review] = await this.reachableAmong(caller, [reviewId]);
    if (!review) throw notFound();
    return review;
  }

  /** Those of these reviews the operator reaches, with one visibility question for all of them. */
  private async reachableAmong(caller: AdminCaller, reviewIds: readonly string[]): Promise<ProductReview[]> {
    const reviews = await this.deps.emFactory().find(ProductReview, { id: { $in: [...reviewIds] } });
    if (reviews.length === 0) return [];
    const scope = await this.deps.visibility.scopeFor(caller.adminUserId);
    const visible = await this.deps.visibility.filterVisible(scope, { productIds: [...new Set(reviews.map((review) => review.productId))] });
    return reviews.filter((review) => visible.productIds.has(review.productId));
  }

  /** The tenant and visibility constraint on `"pr"`; null when the operator sees no product at all. */
  private reach(scope: AdminProductVisibilityScope): Sql | null {
    const tenant = orgScopeSql('"pr"."organization_id"');
    const visible = visibilityPredicateClause(this.deps.visibility.productPredicate(scope, { productId: '"pr"."product_id"' }));
    if (visible === false) return null;
    if (visible === null) return { sql: tenant.sql, params: [...tenant.params] };
    return { sql: `(${tenant.sql}) and ${visible.sql}`, params: [...tenant.params, ...visible.params] };
  }

  private filters(query: ProductReviewAdminListQuery): Sql[] {
    const filters: Sql[] = [];
    const add = (sql: string, ...params: unknown[]) => filters.push({ sql, params });
    if (query.salesChannelId) add(`"pr"."sales_channel_id" = ?`, query.salesChannelId);
    if (query.language) add(`lower("pr"."language") = lower(?) or lower("pr"."language") like lower(?) escape '\\'`, query.language, `${escapeLike(query.language)}-%`);
    if (query.rating !== undefined) add(`"pr"."rating" = ?`, query.rating);
    if (query.verified !== undefined) add(`"pr"."verified" = ?`, query.verified);
    if (query.reported !== undefined) add(query.reported ? `"pr"."open_report_count" > 0` : `"pr"."open_report_count" = 0`);
    if (query.verification === 'none') add(`not "pr"."verified" or "pr"."verification_basis" is null`);
    else if (query.verification) add(`"pr"."verified" and "pr"."verification_basis" = ?`, query.verification);
    if (query.source) add(`"pr"."source" = ?`, query.source);
    if (query.productId) add(`"pr"."product_id" = ?`, query.productId);
    if (query.customerAccountId) add(`"pr"."customer_account_id" = ?`, query.customerAccountId);
    if (query.redacted !== undefined) add(query.redacted ? `"pr"."redacted_at" is not null` : `"pr"."redacted_at" is null`);
    if (query.q) {
      const like = `%${escapeLike(query.q)}%`;
      add(
        `"pr"."title" ilike ? escape '\\' or "pr"."body" ilike ? escape '\\' or "pr"."display_name" ilike ? escape '\\'`,
        like,
        like,
        like,
      );
    }
    return filters;
  }

  // --- rows ----------------------------------------------------------------------------------------

  private async row(caller: AdminCaller, review: ProductReview): Promise<ProductReviewAdminRow> {
    return (await this.toRows(caller, [review]))[0]!;
  }

  private async toRows(caller: AdminCaller, reviews: readonly ProductReview[]): Promise<ProductReviewAdminRow[]> {
    if (reviews.length === 0) return [];
    const productIds = [...new Set(reviews.map((review) => review.productId))];
    const accountIds = [...new Set(reviews.flatMap((review) => (review.customerAccountId ? [review.customerAccountId] : [])))];
    const orderIds = [...new Set(reviews.flatMap((review) => (review.verified && review.verificationBasis === 'order' && review.verifiedOrderId ? [review.verifiedOrderId] : [])))];
    const [products, names, accounts, orders] = await Promise.all([
      this.deps.products().findByIds(productIds),
      this.productNames(reviews),
      accountIds.length && (await this.readsCustomers(caller)) ? this.deps.customerAccounts().findByIds(accountIds) : Promise.resolve([]),
      // In this request's context: an order of an organisation the operator does not reach is not answered.
      orderIds.length ? this.deps.orders().findByIds(orderIds) : Promise.resolve([]),
    ]);
    const skuOf = new Map(products.map((product) => [product.id, product.sku]));
    const nameOf = new Map(accounts.map((account) => [account.id, `${account.firstName} ${account.lastName}`.trim() || null]));
    const reachedOrders = new Set(orders.map((order) => order.id));
    return reviews.map((review) => {
      const confirmed = review.verified && review.verificationBasis != null;
      return {
        ...toPublicReview(review),
        productId: review.productId,
        productName: names.get(`${review.salesChannelId} ${review.language} ${review.productId}`) ?? null,
        productSku: skuOf.get(review.productId) ?? null,
        salesChannelId: review.salesChannelId,
        status: review.status,
        rejectionReason: review.rejectionReason ?? null,
        internalNote: review.internalNote ?? null,
        source: review.source,
        verificationBasis: confirmed ? review.verificationBasis! : null,
        verifiedOrderId: confirmed && review.verifiedOrderId && reachedOrders.has(review.verifiedOrderId) ? review.verifiedOrderId : null,
        verifiedCheckedAt: iso(review.verifiedCheckedAt),
        // A dropped mark keeps its order's id; a review that never had one, or was edited since, holds none.
        verificationLost: !confirmed && review.verifiedOrderId != null,
        redactedAt: iso(review.redactedAt),
        redactionReason: review.redactionReason ?? null,
        externalSource: review.externalSource ?? null,
        externalId: review.externalId ?? null,
        customerAccountId: review.customerAccountId ?? null,
        customerName: review.customerAccountId ? (nameOf.get(review.customerAccountId) ?? null) : null,
        openReportCount: review.openReportCount,
        moderatedByAdminUserId: review.moderatedByAdminUserId ?? null,
        statusChangedAt: iso(review.statusChangedAt)!,
        updatedAt: iso(review.updatedAt)!,
        version: review.version,
      };
    });
  }

  /** A customer's account name is read under the code of the customers screen, never under this module's alone. */
  private readsCustomers(caller: AdminCaller): Promise<boolean> {
    return this.deps.permissions().hasPermission(caller.adminUserId, 'customers:read');
  }

  /** The effective name of each product at its review's channel and language. */
  private async productNames(reviews: readonly ProductReview[]): Promise<Map<string, string>> {
    const groups = new Map<string, { channelId: string; languageCode: string; productIds: Set<string> }>();
    for (const review of reviews) {
      const key = `${review.salesChannelId} ${review.language}`;
      const group = groups.get(key) ?? { channelId: review.salesChannelId, languageCode: review.language, productIds: new Set<string>() };
      group.productIds.add(review.productId);
      groups.set(key, group);
    }
    const names = new Map<string, string>();
    await Promise.all(
      [...groups.values()].map(async (group) => {
        const texts = await this.deps.availability().effectiveTexts([...group.productIds], {
          channelId: group.channelId,
          languageCode: group.languageCode,
        });
        for (const [productId, text] of texts) names.set(`${group.channelId} ${group.languageCode} ${productId}`, text.name);
      }),
    );
    return names;
  }
}
