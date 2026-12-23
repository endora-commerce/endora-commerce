import type { EntityManager } from '@mikro-orm/postgresql';
import {
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE,
  productPath,
  scopeLanguageOf,
  storefrontPagePathFor,
  type CatalogProductAvailabilityPort,
  type CatalogProductUrlKeyReadPort,
  type CommunicationConsentPort,
  type CustomerAccountReadPort,
  type OrderReadPort,
  type OrderRecord,
  type ProductReviewRequestSkipReason,
  type TemplateEmailPort,
  type TransactionalEmailStatePort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled, type SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import {
  closeReviewRequestCommand,
  type ReviewRequestCloseOutcome,
  type ReviewRequestDecision,
} from '../commands/review-request-close.command.js';
import { REVIEW_REQUEST_EMAIL_CODE } from '../email-templates/transactional-defaults.js';
import { ProductReview } from '../entities/product-review.entity.js';
import type { ProductReviewRequest } from '../entities/product-review-request.entity.js';

/**
 * The due review requests, one e-mail each (`specs/215-product-reviews/` FR-060 – FR-062, research R-14).
 *
 * Everything that decides is asked when the e-mail is about to go out, and nothing is taken from the
 * day it was scheduled: the switch, the consent, the order, the products and the recipient.
 */

/** The most requests one sweep handles; the next one, a quarter of an hour later, takes the rest. */
export const REQUEST_SWEEP_LIMIT = 200;
/** A request this long past its day is closed, not sent: it would be news of an old order. */
export const REQUEST_LATE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
/** The most products one e-mail lists, in the order's own order. */
export const REQUEST_PRODUCT_LIMIT = 20;

type Channel = NonNullable<Awaited<ReturnType<SalesChannelResolutionPort['getById']>>>;

export interface ReviewRequestServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly isPresent: () => boolean;
  readonly requestsOffered: (salesChannelId: string) => Promise<boolean>;
  readonly channels: () => Pick<SalesChannelResolutionPort, 'getById'>;
  /** The channel's storefront address, or null while nobody has configured one. */
  readonly storefrontAddress: (salesChannelId: string) => Promise<string | null>;
  readonly consents: () => Pick<CommunicationConsentPort, 'activeAmong' | 'withdrawalToken'>;
  readonly orders: () => Pick<OrderReadPort, 'findById' | 'listItems'>;
  readonly customerAccounts: () => Pick<CustomerAccountReadPort, 'findById'>;
  readonly availability: () => Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveTexts'>;
  readonly urlKeys: () => Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  readonly templateEmail: () => TemplateEmailPort;
  /** Whether the operator has the e-mail switched on: `trySend` answers `true` for one that is off. */
  readonly emailState: () => TransactionalEmailStatePort;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

export type ReviewRequestSweepReport = Record<ReviewRequestCloseOutcome | 'failed', number>;

const skipped = (reason: ProductReviewRequestSkipReason): ReviewRequestDecision => ({
  status: 'skipped',
  reason,
});

export class ReviewRequestService {
  constructor(private readonly deps: ReviewRequestServiceDeps) {}

  /** Whether a request is due at `now` — yes or no, so the sweep can ask outside a scope. */
  async hasWork(now: Date): Promise<boolean> {
    return (await this.#due(now, 1)).length > 0;
  }

  /** One sweep, in its caller's system scope. A request that fails stays due and stops no other. */
  async sweep(now: Date): Promise<ReviewRequestSweepReport> {
    const report: ReviewRequestSweepReport = { sent: 0, skipped: 0, cancelled: 0, postponed: 0, taken: 0, failed: 0 };
    for (const id of await this.#due(now, REQUEST_SWEEP_LIMIT)) {
      if (!this.deps.isPresent()) break;
      try {
        const outcome = await this.deps.commandBus.run(closeReviewRequestCommand(id, (request) => this.#deliver(request, now)));
        report[outcome] += 1;
      } catch (error) {
        rethrowIfModuleDisabled(error);
        report.failed += 1;
        // The error's name only: a mail server's message can hold the address.
        this.deps.log.warn(
          { reviewRequestId: id, error: error instanceof Error ? error.name : 'unknown' },
          'product_reviews: a review request could not be sent; the next sweep tries again',
        );
      }
    }
    if (report.postponed > 0) {
      this.deps.log.warn(
        { postponed: report.postponed },
        'product_reviews: review requests wait: no storefront address is set (sales_channels.storefront_url or STOREFRONT_BASE_URL), or the e-mail product_review_request is deactivated',
      );
    }
    return report;
  }

  async #due(now: Date, limit: number): Promise<string[]> {
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(
        `select "id" from "product_review_requests"
          where "status" = 'scheduled' and "due_at" <= ?
          order by "due_at", "id" limit ${limit}`,
        [now],
      )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  async #deliver(request: ProductReviewRequest, now: Date): Promise<ReviewRequestDecision> {
    const { customerAccountId, salesChannelId } = request;
    const channel = await this.deps.channels().getById(salesChannelId);
    if (channel === null || !(await this.deps.requestsOffered(salesChannelId))) return skipped('disabled');
    const consents = this.deps.consents();
    const consented = await consents.activeAmong([customerAccountId], PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE);
    if (!consented.has(customerAccountId)) return skipped('no_consent');
    const order = await this.deps.orders().findById(request.orderId);
    if (order === null || order.status === 'cancelled') return { status: 'cancelled', reason: 'order_cancelled' };
    if (now.getTime() - request.dueAt.getTime() > REQUEST_LATE_AFTER_MS) return skipped('late');

    const account = await this.deps.customerAccounts().findById(customerAccountId);
    const language = scopeLanguageOf(channel, account?.preferredLanguage);
    const products = await this.#productsToReview(order, channel, language, customerAccountId, now);
    if (products.length === 0) return skipped('nothing_to_review');
    if (account === null || account.deletedAt !== null || account.blockedAt !== null || account.email === '') {
      return skipped('no_recipient');
    }

    const address = await this.deps.storefrontAddress(salesChannelId);
    if (address === null) return { status: 'postponed' };
    if (!(await this.deps.emailState().isActive(REVIEW_REQUEST_EMAIL_CODE))) return { status: 'postponed' };
    const link = await consents.withdrawalToken(customerAccountId, PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE);
    // Withdrawn since the question above.
    if (link === null) return skipped('no_consent');
    const base = address.replace(/\/+$/, '');
    const withdrawalPath = storefrontPagePathFor({ path: '/consent/withdraw/link', channel, requestedLanguage: language });
    const accepted = await this.deps.templateEmail().trySend({
      code: REVIEW_REQUEST_EMAIL_CODE,
      to: account.email,
      messageId: request.id,
      salesChannelId,
      language,
      variables: {
        customer: { firstName: account.firstName },
        order: { businessId: order.businessId },
        products: products.map(({ name, path }) => ({ name, url: `${base}${path}#reviews` })),
        withdrawalUrl: `${base}${withdrawalPath}?token=${encodeURIComponent(link.token)}`,
      },
    });
    if (!accepted) throw new Error('product_reviews: the review-request e-mail has no template');
    return { status: 'sent' };
  }

  /** What the customer bought, can still open on the channel and has not reviewed. */
  async #productsToReview(
    order: OrderRecord,
    channel: Channel,
    languageCode: string,
    customerAccountId: string,
    now: Date,
  ): Promise<Array<{ name: string; path: string }>> {
    const bought = [...new Set((await this.deps.orders().listItems(order.id)).map((item) => item.productId))];
    if (bought.length === 0) return [];
    const scope = { channelId: channel.id, languageCode };
    const [available, reviews] = await Promise.all([
      this.deps.availability().filterAvailable(bought, {
        ...scope,
        now,
        audience: { organizationId: order.organizationId, authenticated: true, customerAccountId },
      }),
      this.deps.emFactory().find(ProductReview, { customerAccountId, productId: { $in: bought } }, { fields: ['productId'] }),
    ]);
    const reviewed = new Set(reviews.map((review) => review.productId));
    const open = bought.filter((id) => available.has(id) && !reviewed.has(id));
    if (open.length === 0) return [];
    const [texts, keys] = await Promise.all([
      this.deps.availability().effectiveTexts(open, scope),
      this.deps.urlKeys().effectiveKeys(open, channel.id),
    ]);
    return open
      .flatMap((id) => {
        const [name, key] = [texts.get(id)?.name, keys.get(id)?.get(languageCode)];
        return name && key ? [{ name, path: productPath({ key, languageCode, channel }) }] : [];
      })
      .slice(0, REQUEST_PRODUCT_LIMIT);
  }
}
