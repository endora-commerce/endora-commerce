import type { EntityManager } from '@mikro-orm/postgresql';
import {
  COMMUNICATION_CONSENT_ONE_CLICK_PATH,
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
  type TransactionalEmailSender,
  type TransactionalEmailStatePort,
  type TransactionalSendOutcome,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled, type SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import {
  REQUEST_CLAIM_MS,
  claimReviewRequestCommand,
  closeReviewRequestCommand,
  releaseReviewRequestCommand,
  type ReviewRequestCloseOutcome,
  type ReviewRequestDecision,
} from '../commands/review-request-close.command.js';
import { REVIEW_REQUEST_EMAIL_CODE } from '../email-templates/transactional-defaults.js';
import { keptLines, paymentCounts, type PurchaseVerificationDeps } from './purchase-verification.service.js';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';

/**
 * The due review requests, one e-mail each (`specs/215-product-reviews/` FR-060 – FR-062, research R-14).
 *
 * Everything that decides is asked when the e-mail is about to go out, and nothing is taken from the
 * day it was scheduled: the switch, the consent, the order, the products and the recipient.
 */

/** The most requests one sweep sends or closes; the next one, a quarter of an hour later, takes the rest. */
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
  readonly consents: () => Pick<CommunicationConsentPort, 'activeAmong' | 'withdrawalToken' | 'emailSent'>;
  readonly orders: () => Pick<OrderReadPort, 'findById' | 'listItems'>;
  readonly customerAccounts: () => Pick<CustomerAccountReadPort, 'findById'>;
  readonly availability: () => Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveTexts'>;
  readonly urlKeys: () => Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  readonly returnsPresent: PurchaseVerificationDeps['returnsPresent'];
  /** `returnRefundReadPort`, resolved per call and only while `returns` is present. */
  readonly returns: () => ReturnType<PurchaseVerificationDeps['returns']>;
  /**
   * The sender itself and not `templateEmailPort`, whose `true` also covers an e-mail nobody was sent.
   * `undefined` while the composition has none.
   */
  readonly emailSender: () => TransactionalEmailSender | undefined;
  /** Whether the operator has the e-mail switched on, asked first: the sender records every refusal. */
  readonly emailState: () => TransactionalEmailStatePort;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

export type ReviewRequestSweepReport = Record<ReviewRequestCloseOutcome | 'failed', number>;

/** What one sweep learns on its way and does not ask again. */
interface SweepRun {
  /** No e-mail can go out now, on any channel: switched off, or no mail server. */
  mailOff: boolean;
  /** The storefront address by channel. */
  readonly addresses: Map<string, string | null>;
}

/** What is to be written of a request, and the consent its e-mail was sent under. */
interface Delivery {
  readonly decision: ReviewRequestDecision | 'taken';
  /** Whether this sweep holds the request: it did since just before the e-mail. */
  readonly claimed?: boolean;
  readonly consentId?: string;
}

const skipped = (reason: ProductReviewRequestSkipReason): ReviewRequestDecision => ({
  status: 'skipped',
  reason,
});

export class ReviewRequestService {
  constructor(private readonly deps: ReviewRequestServiceDeps) {}

  /** Whether a request is due at `now` — yes or no, so the sweep can ask outside a scope. */
  async hasWork(now: Date): Promise<boolean> {
    return (await this.#due(now, 1, null)).length > 0;
  }

  /**
   * One sweep, in its caller's system scope. A request that fails stays due and stops no other. One that
   * waits for its channel's storefront address does not count towards the limit and is read past, so it
   * holds back no other channel's. One that finds the e-mail off ends the sweep: it is off for all of
   * them. Every request is closed after {@link REQUEST_LATE_AFTER_MS}, which bounds how many can wait.
   */
  async sweep(now: Date): Promise<ReviewRequestSweepReport> {
    const report: ReviewRequestSweepReport = { sent: 0, skipped: 0, cancelled: 0, postponed: 0, taken: 0, failed: 0 };
    const run: SweepRun = { mailOff: false, addresses: new Map() };
    let handled = 0;
    for await (const id of this.#eachDue(now)) {
      if (handled >= REQUEST_SWEEP_LIMIT || run.mailOff || !this.deps.isPresent()) break;
      try {
        const outcome = await this.#handle(id, now, run);
        report[outcome] += 1;
        if (outcome !== 'postponed' && outcome !== 'taken') handled += 1;
      } catch (error) {
        rethrowIfModuleDisabled(error);
        report.failed += 1;
        handled += 1;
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
        'product_reviews: review requests wait: no storefront address is set (sales_channels.storefront_url or STOREFRONT_BASE_URL), the e-mail product_review_request is deactivated, or no mail server is configured',
      );
    }
    return report;
  }

  /** Every due request, the longest overdue first, a page at a time. */
  async *#eachDue(now: Date): AsyncGenerator<string> {
    let after: string | null = null;
    for (;;) {
      const page: string[] = await this.#due(now, REQUEST_SWEEP_LIMIT, after);
      yield* page;
      if (page.length < REQUEST_SWEEP_LIMIT) return;
      after = page[page.length - 1]!;
    }
  }

  async #due(now: Date, limit: number, after: string | null): Promise<string[]> {
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(
        `select "id" from "product_review_requests"
          where "status" = 'scheduled' and "due_at" <= ?
            and ("sending_since" is null or "sending_since" <= ?)
            ${after === null ? '' : 'and ("due_at", "id") > (select "due_at", "id" from "product_review_requests" where "id" = ?)'}
          order by "due_at", "id" limit ${limit}`,
        [now, new Date(Date.now() - REQUEST_CLAIM_MS), ...(after === null ? [] : [after])],
      )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  /** Decides, sends and closes one request, each on its own: what happens after the e-mail is out cannot undo its record. */
  async #handle(id: string, now: Date, run: SweepRun): Promise<ReviewRequestCloseOutcome> {
    const request = await this.deps.emFactory().findOne(ProductReviewRequest, { id, status: 'scheduled' });
    if (request === null) return 'taken';
    const { decision, claimed = false, consentId } = await this.#deliver(request, now, run);
    if (decision === 'taken') return 'taken';
    if (decision.status === 'postponed') return 'postponed';
    const close = () => this.deps.commandBus.run(closeReviewRequestCommand(id, decision, claimed));
    const outcome = await close().catch((error: unknown) => {
      rethrowIfModuleDisabled(error);
      // The e-mail is out: one write that fails is no reason to send it again.
      if (decision.status !== 'sent') throw error;
      return close();
    });
    if (consentId !== undefined) await this.#recordOnConsent(consentId, id);
    return outcome;
  }

  async #deliver(request: ProductReviewRequest, now: Date, run: SweepRun): Promise<Delivery> {
    const { customerAccountId, salesChannelId } = request;
    const channel = await this.deps.channels().getById(salesChannelId);
    if (channel === null || !(await this.deps.requestsOffered(salesChannelId))) return { decision: skipped('disabled') };
    const consents = this.deps.consents();
    const consented = await consents.activeAmong([customerAccountId], PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE, salesChannelId);
    if (!consented.has(customerAccountId)) return { decision: skipped('no_consent') };
    if (now.getTime() - request.dueAt.getTime() > REQUEST_LATE_AFTER_MS) return { decision: skipped('late') };
    const order = await this.deps.orders().findById(request.orderId);
    if (order === null || order.status === 'cancelled') return { decision: { status: 'cancelled', reason: 'order_cancelled' } };
    const address = await this.#addressOf(salesChannelId, run);
    if (address === null) return { decision: { status: 'postponed' } };

    const account = await this.deps.customerAccounts().findById(customerAccountId);
    const language = scopeLanguageOf(channel, account?.preferredLanguage);
    const products = await this.#productsToReview(order, channel, language, customerAccountId, now);
    if (products.length === 0) return { decision: skipped('nothing_to_review') };
    if (account === null || account.deletedAt !== null || account.blockedAt !== null || account.email === '') {
      return { decision: skipped('no_recipient') };
    }

    if (!(await this.deps.emailState().isActive(REVIEW_REQUEST_EMAIL_CODE))) return { decision: this.#mailIsOff(run) };
    const consent = { customerAccountId, purposeCode: PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE, salesChannelId };
    const link = await consents.withdrawalToken(consent);
    // Withdrawn since the question above.
    if (link === null) return { decision: skipped('no_consent') };
    const base = address.replace(/\/+$/, '');
    const withdrawalPath = storefrontPagePathFor({ path: '/consent/withdraw/link', channel, requestedLanguage: language });
    // Issue #3029 — the mail program's own button: the same token, at the address whose POST withdraws.
    const oneClickPath = storefrontPagePathFor({ path: COMMUNICATION_CONSENT_ONE_CLICK_PATH, channel, requestedLanguage: language });
    const token = encodeURIComponent(link.token);
    const sender = this.deps.emailSender();
    if (sender === undefined) return { decision: this.#mailIsOff(run) };
    if (!(await this.deps.commandBus.run(claimReviewRequestCommand(request.id)))) return { decision: 'taken' };
    let status: TransactionalSendOutcome['status'] | undefined;
    try {
      ({ status } = await sender.send({
        code: REVIEW_REQUEST_EMAIL_CODE,
        to: account.email,
        messageId: request.id,
        salesChannelId,
        language,
        variables: {
          customer: { firstName: account.firstName },
          order: { businessId: order.businessId },
          products: products.map(({ name, path }) => ({ name, url: `${base}${path}#reviews` })),
          withdrawalUrl: `${base}${withdrawalPath}?token=${token}`,
        },
        listUnsubscribe: { url: `${base}${oneClickPath}?token=${token}` },
      }));
    } finally {
      if (status !== 'sent' && status !== 'logged') await this.deps.commandBus.run(releaseReviewRequestCommand(request.id));
    }
    switch (status) {
      case 'sent':
        return { decision: { status: 'sent' }, claimed: true, consentId: link.consentId };
      // The console driver: the message is in the process log and will never reach the customer.
      case 'logged':
        return { decision: skipped('logged'), claimed: true };
      case 'deactivated':
      case 'no_transport':
        return { decision: this.#mailIsOff(run) };
      case 'no_definition':
        throw new Error('product_reviews: the review-request e-mail has no template');
    }
  }

  /** The e-mail is out: a time that cannot be recorded must not have it sent again. */
  async #recordOnConsent(consentId: string, requestId: string): Promise<void> {
    try {
      await this.deps.consents().emailSent(consentId);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.deps.log.warn({ err: error, requestId }, 'product_reviews: the time of a sent review request was not recorded with its consent');
    }
  }

  #mailIsOff(run: SweepRun): ReviewRequestDecision {
    run.mailOff = true;
    return { status: 'postponed' };
  }

  async #addressOf(salesChannelId: string, run: SweepRun): Promise<string | null> {
    const known = run.addresses.get(salesChannelId);
    if (known !== undefined) return known;
    const address = await this.deps.storefrontAddress(salesChannelId);
    run.addresses.set(salesChannelId, address);
    return address;
  }

  /** What the customer bought and kept, can still open on the channel and has not reviewed. */
  async #productsToReview(
    order: OrderRecord,
    channel: Channel,
    languageCode: string,
    customerAccountId: string,
    now: Date,
  ): Promise<Array<{ name: string; path: string }>> {
    // Asked only about a purchase whose review would be verified.
    if (!paymentCounts(order.paymentStatus)) return [];
    const lines = (await this.deps.orders().listItems(order.id)).map(({ id, quantity, productId }) => ({ orderItemId: id, quantity, productId }));
    const kept = await keptLines(this.deps.returnsPresent() ? this.deps.returns() : null, {
      orderId: order.id,
      refunded: order.paymentStatus === 'refunded',
      lines,
    });
    const bought = [...new Set((kept ?? []).map((line) => line.productId))];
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
