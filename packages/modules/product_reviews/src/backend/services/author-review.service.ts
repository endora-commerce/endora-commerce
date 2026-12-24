import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  productPath,
  type CatalogProductAvailabilityPort,
  type CatalogProductUrlKeyReadPort,
  type CustomerAccountReadPort,
  type ChannelUrlFacts,
  type ProductAudience,
  type ProductReviewCreateInput,
  type ProductReviewEligibility,
  type ProductReviewOwn,
  type ProductReviewOwnPage,
  type ProductReviewReportInput,
  type ProductReviewUpdateInput,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  deleteReviewCommand,
  submitReviewCommand,
  updateReviewCommand,
  type ReviewAuthor,
  type ReviewWritePolicy,
} from '../commands/review-submission.command.js';
import { reportReviewCommand } from '../commands/review-report.command.js';
import { ProductReview } from '../entities/product-review.entity.js';
import type { PurchaseVerificationService } from './purchase-verification.service.js';
import { toPublicReview } from './public-review-read.service.js';
import type { RatingSummaryService } from './rating-summary.service.js';
import { languageFilterOf, type ReviewScope } from './review-scope.js';
import type { ProductReviewsRevalidation } from './storefront-revalidation.js';

/**
 * The signed-in customer's side of reviews (`specs/215-product-reviews/` contracts/storefront-api.md
 * §2; FR-010 – FR-018): eligibility, writing, editing and deleting one's own reviews, and reading
 * them back.
 *
 * Runs in the **request's customer context**: the entity filter of a `@CustomerScoped` entity shows
 * the caller only their own reviews, and `orders` answers only the orders the caller may read. The
 * attribution is the session's; the organisation is re-resolved through `customerAccountReadPort`
 * when the actor carries none (the forms precedent, `specs/170-forms-module/` T001(c)).
 */

/** The author's own reviews per page. */
export const OWN_REVIEWS_PAGE_SIZE = 20;

/** The customer half of `request.actor`. */
export interface CustomerActor {
  readonly customerAccountId: string;
  readonly organizationId: string | null;
}

/** Everything a customer request resolved before it reached the service. */
export interface AuthorRequest {
  readonly actor: CustomerActor;
  readonly channel: ChannelUrlFacts & { readonly id: string };
  /** The request's language, resolved against the channel. */
  readonly language: string;
  readonly audience: ProductAudience;
  /** An administrator opened the session on the customer's behalf: it reads, and writes nothing (FR-010a). */
  readonly onBehalf: boolean;
}

export interface AuthorReviewDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly scope: ReviewScope;
  readonly verification: PurchaseVerificationService;
  readonly summaries: RatingSummaryService;
  readonly customerAccounts: () => Pick<CustomerAccountReadPort, 'findById'>;
  readonly availability: () => Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveTexts'>;
  readonly urlKeys: () => Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  /** Drops the storefront's cached reviews of a product, best-effort. */
  readonly revalidation: Pick<ProductReviewsRevalidation, 'products'>;
}

const productNotFound = () => new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
const notOffered = () => new HttpError(404, ERROR_CODES.PRODUCT_REVIEWS_NOT_OFFERED, 'Reviews are not collected on this sales channel.');

/**
 * "First L." — the name a review is shown under unless its author chooses another (FR-011). An account
 * without a name gets none: a word stored here would be one language's, and the storefront shows
 * *Anonymous customer* in the reader's own.
 */
export function defaultDisplayName(firstName: string | null | undefined, lastName: string | null | undefined): string | null {
  const first = (firstName ?? '').trim();
  const initial = (lastName ?? '').trim().charAt(0).toUpperCase();
  const name = [first, initial ? `${initial}.` : ''].filter((part) => part !== '').join(' ');
  return name === '' ? null : name.slice(0, 60);
}

export class AuthorReviewService {
  constructor(private readonly deps: AuthorReviewDeps) {}

  /** The author as the server knows them, and the name a review would be shown under. */
  private async author(actor: CustomerActor): Promise<{ author: ReviewAuthor; displayName: string | null }> {
    const account = await this.deps.customerAccounts().findById(actor.customerAccountId);
    const organizationId = actor.organizationId || account?.organizationId;
    // Every transacting customer has an Organization (Principle XI); an account without one is not an
    // author, and nothing is written for it.
    if (!account || !organizationId) throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Sign in to review products.');
    return {
      author: { customerAccountId: actor.customerAccountId, organizationId },
      displayName: defaultDisplayName(account.firstName, account.lastName),
    };
  }

  private async assertAvailable(request: AuthorRequest, productId: string): Promise<void> {
    const available = await this.deps.availability().filterAvailable([productId], {
      channelId: request.channel.id,
      languageCode: request.language,
      audience: request.audience,
    });
    if (!available.has(productId)) throw productNotFound();
  }

  private async policyOf(channelId: string): Promise<ReviewWritePolicy> {
    const [settings, blockedTerms] = await Promise.all([this.deps.scope.channelSettings(channelId), this.deps.scope.blockedTerms()]);
    return { submissionPolicy: settings.submissionPolicy, moderationMode: settings.moderationMode, blockedTerms };
  }

  async eligibility(request: AuthorRequest, productId: string): Promise<ProductReviewEligibility> {
    await this.assertAvailable(request, productId);
    const { author, displayName } = await this.author(request.actor);
    const settings = await this.deps.scope.channelSettings(request.channel.id);
    const answer = (reason: ProductReviewEligibility['reason'], extra: Partial<ProductReviewEligibility> = {}): ProductReviewEligibility => ({
      canReview: reason === 'ok',
      reason,
      existingReviewId: null,
      wouldBeVerified: null,
      defaultDisplayName: displayName,
      // A signed-in shopper may report the reviews on the page; not from a session opened on their behalf.
      canReport: settings.offered && !request.onBehalf,
      ...extra,
    });
    if (!settings.offered) return answer('not_offered');
    // Before the review and the purchase are looked at: neither a form nor a badge is on offer here.
    if (request.onBehalf) return answer('on_behalf');
    // Whole, not a partial load: the request's identity map would hand the partial entity to a later read.
    const existing = await this.deps.emFactory().findOne(ProductReview, { customerAccountId: author.customerAccountId, productId });
    if (existing) return answer('already_reviewed', { existingReviewId: existing.id });
    // The purchase is looked up on a verified-buyers channel only (review S13).
    if (settings.submissionPolicy !== 'verified_buyers') return answer('ok');
    const { verified } = await this.deps.verification.verify(author, productId, new Date());
    return answer(verified ? 'ok' : 'purchase_required', { wouldBeVerified: verified });
  }

  async submit(request: AuthorRequest, input: ProductReviewCreateInput): Promise<ProductReviewOwn> {
    await this.assertAvailable(request, input.productId);
    const settings = await this.deps.scope.channelSettings(request.channel.id);
    if (!settings.offered) throw notOffered();
    const { author, displayName } = await this.author(request.actor);
    const review = await this.deps.commandBus.run(
      submitReviewCommand({
        author,
        productId: input.productId,
        salesChannelId: request.channel.id,
        language: request.language,
        rating: input.rating,
        title: input.title || null,
        body: input.body || null,
        displayName: input.displayName === undefined ? displayName : input.displayName || null,
        policy: await this.policyOf(request.channel.id),
        verify: (cutOff) => this.deps.verification.verify(author, input.productId, cutOff),
        summaries: this.deps.summaries,
      }),
    );
    return (await this.toOwn(request, [review]))[0]!;
  }

  /**
   * An edit is allowed on the review's own channel's terms, whichever channel the request names and
   * whether or not that channel still collects reviews: the author's text is theirs to correct.
   */
  async update(request: AuthorRequest, reviewId: string, input: ProductReviewUpdateInput): Promise<ProductReviewOwn> {
    const { author } = await this.author(request.actor);
    const { expectedVersion, ...changes } = input;
    const review = await this.deps.commandBus.run(
      updateReviewCommand({
        author,
        reviewId,
        expectedVersion,
        changes,
        policy: (channelId) => this.policyOf(channelId),
        verify: (cutOff, productId) => this.deps.verification.verify(author, productId, cutOff),
        summaries: this.deps.summaries,
      }),
    );
    // An edit of a published review that stays published emits no event, and the storefront caches the
    // published text. A deletion and a change of status or badge emit theirs.
    if (review.status === 'approved') await this.deps.revalidation.products([review.productId]);
    return (await this.toOwn(request, [review]))[0]!;
  }

  async delete(request: AuthorRequest, reviewId: string): Promise<void> {
    const { author } = await this.author(request.actor);
    await this.deps.commandBus.run(deleteReviewCommand({ author, reviewId, summaries: this.deps.summaries }));
  }

  /**
   * Reports a review the caller can see on the request channel (User Story 5, FR-040). A repeat
   * answers as the first did and writes nothing; a review the caller cannot see answers as a missing one.
   */
  async report(request: AuthorRequest, reviewId: string, input: ProductReviewReportInput): Promise<void> {
    const settings = await this.deps.scope.channelSettings(request.channel.id);
    if (!settings.offered) throw new HttpError(404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND, 'Product review not found.');
    const { author } = await this.author(request.actor);
    const channelIds = await this.deps.scope.poolOf(request.channel.id);
    await this.deps.commandBus.run(
      reportReviewCommand({
        reporter: author,
        reviewId,
        reason: input.reason,
        channelIds,
        language: languageFilterOf(settings.languageDisplay, request.language),
        isAvailable: async (productId) =>
          (
            await this.deps.availability().filterAvailable([productId], {
              channelId: request.channel.id,
              languageCode: request.language,
              audience: request.audience,
            })
          ).has(productId),
      }),
    );
  }

  /** The caller's reviews on every channel, newest first (FR-018). */
  async listOwn(request: AuthorRequest, page: number): Promise<ProductReviewOwnPage> {
    const em = this.deps.emFactory();
    const where = { customerAccountId: request.actor.customerAccountId };
    const [reviews, total] = await em.findAndCount(ProductReview, where, {
      orderBy: { createdAt: 'desc', id: 'desc' },
      limit: OWN_REVIEWS_PAGE_SIZE,
      offset: (page - 1) * OWN_REVIEWS_PAGE_SIZE,
    });
    return {
      reviews: await this.toOwn(request, reviews),
      page,
      pageSize: OWN_REVIEWS_PAGE_SIZE,
      pageCount: Math.ceil(total / OWN_REVIEWS_PAGE_SIZE),
    };
  }

  /** The author's view: the public one plus the product, the status and the reason. Never the note. */
  private async toOwn(request: AuthorRequest, reviews: readonly ProductReview[]): Promise<ProductReviewOwn[]> {
    const productIds = [...new Set(reviews.map((review) => review.productId))];
    const scope = { channelId: request.channel.id, languageCode: request.language };
    const [available, texts, keys] = productIds.length
      ? await Promise.all([
          this.deps.availability().filterAvailable(productIds, { ...scope, audience: request.audience }),
          this.deps.availability().effectiveTexts(productIds, scope),
          this.deps.urlKeys().effectiveKeys(productIds, request.channel.id),
        ])
      : [new Set<string>(), new Map(), new Map()];
    return reviews.map((review) => {
      const shown = available.has(review.productId);
      const key = shown ? keys.get(review.productId)?.get(request.language) : undefined;
      return {
        ...toPublicReview(review),
        productId: review.productId,
        productName: shown ? (texts.get(review.productId)?.name ?? null) : null,
        productPath: key ? productPath({ key, languageCode: request.language, channel: request.channel }) : null,
        status: review.status,
        rejectionReason: review.rejectionReason ?? null,
        salesChannelId: review.salesChannelId,
        version: review.version,
      };
    });
  }
}
