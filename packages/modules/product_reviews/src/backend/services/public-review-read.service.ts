import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CatalogProductAvailabilityPort,
  type ProductAudience,
  type ProductReviewPublic,
  type ProductReviewsPage,
  type ProductReviewsListing,
  type ProductReviewSummariesResponse,
  type ProductReviewSummary,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { ProductReview } from '../entities/product-review.entity.js';
import { primaryLanguage, type RatingSummary, type RatingSummaryService } from './rating-summary.service.js';
import { languageFilterOf, type ReviewScope } from './review-scope.js';
import { verificationStatementFor } from './verification-statement.js';

/**
 * The public reads (`specs/215-product-reviews/` contracts/storefront-api.md §1; FR-030 – FR-034,
 * research R-7, R-8, R-10).
 *
 * A review is `@CustomerScoped`, and an anonymous reader holds no customer: the reads run under the
 * one system-scope reason below, and what they answer is limited by construction — approved reviews
 * of an available product, on the request channel's pool, projected through {@link toPublicReview},
 * which names no account and no organisation (FR-034).
 */

export const PRODUCT_REVIEWS_PUBLIC_READ_REASON =
  'product_reviews: the public reviews of an available product, approved ones only, without their authors';

/** What the public answer of one review says: no id of a person or an organisation, never the note. */
export function toPublicReview(review: ProductReview): ProductReviewPublic {
  // A null column may hydrate as `undefined`; every optional value is read with `??` / `!= null`.
  const reply = review.replyBody != null && review.repliedAt != null ? { body: review.replyBody, repliedAt: review.repliedAt.toISOString() } : null;
  return {
    id: review.id,
    rating: review.rating,
    title: review.title ?? null,
    body: review.body ?? null,
    displayName: review.displayName ?? null,
    language: review.language,
    verification: review.verified && review.verificationBasis ? review.verificationBasis : 'none',
    imported: review.source === 'import',
    editedByShop: review.redactedAt != null,
    createdAt: review.createdAt.toISOString(),
    reply,
  };
}

const EMPTY_SUMMARY: ProductReviewSummary = {
  reviewCount: 0,
  textReviewCount: 0,
  averageRating: null,
  distribution: [0, 0, 0, 0, 0],
  verifiedCount: 0,
};

function publicSummary(summary: RatingSummary): ProductReviewSummary {
  return {
    reviewCount: summary.reviewCount,
    textReviewCount: summary.textReviewCount,
    averageRating: summary.averageRating,
    distribution: [...summary.distribution] as ProductReviewSummary['distribution'],
    verifiedCount: summary.verifiedCount,
  };
}

/** What a public request resolved: the channel, its language and the reader's audience. */
export interface PublicReadRequest {
  readonly channelId: string;
  readonly language: string;
  readonly audience: ProductAudience;
}

export interface PublicReviewReadDeps {
  readonly emFactory: () => EntityManager;
  readonly scope: ReviewScope;
  readonly summaries: RatingSummaryService;
  readonly availability: () => Pick<CatalogProductAvailabilityPort, 'filterAvailable'>;
}

export class PublicReviewReadService {
  constructor(private readonly deps: PublicReviewReadDeps) {}

  private available(request: PublicReadRequest, productIds: readonly string[]): Promise<Set<string>> {
    return this.deps.availability().filterAvailable(productIds, {
      channelId: request.channelId,
      languageCode: request.language,
      audience: request.audience,
    });
  }

  async readProduct(request: PublicReadRequest, productId: string, page: number): Promise<ProductReviewsPage> {
    // An unavailable product answers exactly as an unknown one (FR-015).
    if (!(await this.available(request, [productId])).has(productId)) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    const settings = await this.deps.scope.channelSettings(request.channelId);
    const frame = {
      productId,
      moderationMode: settings.moderationMode,
      // The operator's text for the page language; null shows the built-in default (FR-090). A channel
      // that offers no reviews shows nothing, so it states nothing either.
      verificationStatement: settings.offered ? verificationStatementFor(settings.verificationStatement, request.language) : null,
      languageDisplay: settings.languageDisplay,
      page,
      pageSize: settings.pageSize,
    };
    if (!settings.offered) {
      return { ...frame, offered: false, statementPolicy: settings.submissionPolicy, summary: EMPTY_SUMMARY, reviews: [], pageCount: 0 };
    }
    const pool = await this.deps.scope.poolOf(request.channelId);
    const language = languageFilterOf(settings.languageDisplay, request.language);
    const [summary, policies] = await Promise.all([
      withSystemScope(PRODUCT_REVIEWS_PUBLIC_READ_REASON, () => this.deps.summaries.readSummary({ productId, channelIds: pool, language })),
      this.deps.scope.submissionPolicies(pool),
    ]);
    const reviews = await withSystemScope(PRODUCT_REVIEWS_PUBLIC_READ_REASON, () =>
      this.page(productId, pool, language, primaryLanguage(request.language), page, settings.pageSize),
    );
    // The weakest policy the visible reviews were collected under (FR-090, research R-27).
    const statementPolicy =
      policies.every((policy) => policy === 'verified_buyers') && summary.unverifiedStorefrontCount === 0 ? 'verified_buyers' : 'signed_in';
    return {
      ...frame,
      offered: true,
      statementPolicy,
      summary: publicSummary(summary),
      reviews: reviews.map(toPublicReview),
      pageCount: Math.ceil(summary.reviewCount / settings.pageSize),
    };
  }

  /**
   * One page of approved reviews, newest first; under `all`, the page language's first. The order and
   * the filter are the summary's: the page lists exactly what the summary counts (FR-033).
   */
  private async page(
    productId: string,
    channelIds: readonly string[],
    language: string | null,
    pageLanguage: string,
    page: number,
    pageSize: number,
  ): Promise<ProductReview[]> {
    const em = this.deps.emFactory();
    const primary = `lower(split_part("language", '-', 1))`;
    const rows = (await em.getConnection().execute(
      `select "id" from "product_reviews"
        where "product_id" = ? and "status" = 'approved' and "sales_channel_id" = any(?::uuid[])
          ${language === null ? '' : `and ${primary} = ?`}
        order by case when ${primary} = ? then 0 else 1 end, "created_at" desc, "id" desc
        limit ? offset ?`,
      [
        productId,
        `{${channelIds.join(',')}}`,
        ...(language === null ? [] : [language]),
        pageLanguage,
        pageSize,
        (page - 1) * pageSize,
      ],
    )) as Array<{ id: string }>;
    if (rows.length === 0) return [];
    const byId = new Map((await em.find(ProductReview, { id: { $in: rows.map((row) => row.id) } })).map((review) => [review.id, review]));
    return rows.map((row) => byId.get(row.id)).filter((review): review is ProductReview => review !== undefined);
  }

  /**
   * Whether lists of products on the request channel show averages (#2973): the condition
   * {@link readSummaries} answers nothing under, so a storefront that reads false need not ask it.
   */
  async readListing(request: PublicReadRequest): Promise<ProductReviewsListing> {
    const settings = await this.deps.scope.channelSettings(request.channelId);
    return { listingStars: settings.offered && settings.listingStars };
  }

  /** The listing stars: only available products with a visible review (FR-037). */
  async readSummaries(request: PublicReadRequest, productIds: readonly string[]): Promise<ProductReviewSummariesResponse> {
    const settings = await this.deps.scope.channelSettings(request.channelId);
    if (!settings.offered || !settings.listingStars) return { summaries: {} };
    const available = [...(await this.available(request, productIds))];
    if (available.length === 0) return { summaries: {} };
    const pool = await this.deps.scope.poolOf(request.channelId);
    const language = languageFilterOf(settings.languageDisplay, request.language);
    const counted = await withSystemScope(PRODUCT_REVIEWS_PUBLIC_READ_REASON, () =>
      this.deps.summaries.readListingSummaries(available, { channelIds: pool, language }),
    );
    const summaries: ProductReviewSummariesResponse['summaries'] = {};
    for (const [productId, summary] of counted) {
      if (summary.reviewCount > 0 && summary.averageRating !== null) {
        summaries[productId] = { reviewCount: summary.reviewCount, averageRating: summary.averageRating };
      }
    }
    return { summaries };
  }
}
