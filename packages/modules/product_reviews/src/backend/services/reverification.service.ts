import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ORDER_PAYMENT_STATUS_CHANGED_EVENT,
  RETURN_REFUND_SETTLED_EVENT,
  type CustomerAccountReadPort,
  type OrderReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import { reverifyReviewCommand } from '../commands/review-reverify.command.js';
import { ProductReview } from '../entities/product-review.entity.js';
import type { PurchaseVerification, PurchaseVerificationService } from './purchase-verification.service.js';
import type { RatingSummaryService } from './rating-summary.service.js';

/**
 * Re-checking the *Verified purchase* badge (`specs/215-product-reviews/` FR-019, research R-5a,
 * option D of the ruling of 2026-12-22).
 *
 * **It runs only in the module's worker**, inside the one system scope the maintenance worker enters
 * for it. A subscriber may run in a customer's request and only enqueues.
 *
 * **What decides** ({@link ReverificationService.decide}):
 *
 * 1. the author's account row. Missing, deleted, blocked, anonymised or without an organisation
 *    confirms nothing;
 * 2. the author's own orders, in the organisation of **that row**, never of the review: under a system
 *    scope `orders` pins the read to the organisation it is given. The stored order is asked about by
 *    itself and stays while it counts; another one may take over a badge that would drop, and may grant one after a payment.
 *    A settlement restores a badge only for the stored order;
 * 3. a stored order of **another** organisation is read alone. No other order of that organisation is
 *    ever looked for, and a review that stores no order is not granted one here.
 *
 * While `returns` is absent nothing is granted or moved, and a badge drops only when its account no
 * longer qualifies or its order alone decides it (cancelled, not paid).
 *
 * **What leaves the module.** Nothing about an order: the event says whether the review is verified,
 * and a failure is logged as counts and codes, never as a message, which could name one.
 */

export type ReverifyTrigger =
  /** Something that can only take the badge away. */
  | 'revoke'
  /** A payment. */
  | 'grant'
  /** A return or a complaint was settled. */
  | 'settlement'
  /** The daily run, for the events nobody heard. */
  | 'daily';

export interface ReverifyRequest {
  readonly trigger: Exclude<ReverifyTrigger, 'daily'>;
  readonly orderId: string;
}

/** The reviews each daily pass re-checks at most, longest unchecked first (review N-new-7). */
export const REVERIFY_PASS_LIMIT = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const REVERIFY_VERIFIED_AFTER_MS = 30 * DAY_MS;
export const REVERIFY_UNVERIFIED_WINDOW_MS = 90 * DAY_MS;
/** How often one review is decided again when it, or its order, changed underneath. */
const MAX_ROUNDS = 4;

const TRIGGERS: Readonly<Record<string, ReverifyRequest['trigger']>> = {
  'order.cancelled.v1': 'revoke',
  'payment.failed.v1': 'revoke',
  'payment.refunded.v1': 'revoke',
  'payment.received.v1': 'grant',
  [RETURN_REFUND_SETTLED_EVENT]: 'settlement',
};
/** The events of `orders`, `payments` and `returns` a re-check follows. */
export const REVERIFY_EVENTS: readonly string[] = Object.freeze([...Object.keys(TRIGGERS), ORDER_PAYMENT_STATUS_CHANGED_EVENT]);

const uuid = z.string().uuid();
const isUuid = (value: unknown): value is string => uuid.safeParse(value).success;

/**
 * What an event asks for, or null: a payload without an order id asks for nothing.
 *
 * A payment announces both `payment.received.v1` and a payment status, so its order is re-checked
 * twice. The second finds nothing to change. A `jobId` per order would not do: the queue keeps its
 * last completed jobs and would drop a later event of the same order.
 */
export function reverifyRequestOf(eventName: string, payload: unknown): ReverifyRequest | null {
  const event = (payload ?? {}) as { orderId?: unknown; to?: unknown };
  if (!isUuid(event.orderId)) return null;
  if (eventName === ORDER_PAYMENT_STATUS_CHANGED_EVENT) {
    return { trigger: event.to === 'paid' || event.to === 'deferred' ? 'grant' : 'revoke', orderId: event.orderId };
  }
  const trigger = TRIGGERS[eventName];
  return trigger === undefined ? null : { trigger, orderId: event.orderId };
}

/** What a decision reads of a review. */
export interface ReverifiableReview {
  readonly id: string;
  readonly productId: string;
  readonly customerAccountId: string;
  readonly verified: boolean;
  readonly verifiedOrderId: string | null;
  readonly authoredAt: Date;
  readonly version: number;
}

export interface ReverifyReport {
  readonly checked: number;
  readonly changed: number;
  /** Not re-checked: a port or the database failed. Nothing was written for these. */
  readonly skipped: number;
}

export interface ReverificationDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly verification: PurchaseVerificationService;
  readonly customerAccounts: () => Pick<CustomerAccountReadPort, 'findById'>;
  readonly orders: () => Pick<OrderReadPort, 'findById' | 'listItems'>;
  readonly summaries: Pick<RatingSummaryService, 'recomputeProduct'>;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/** A review kept changing underneath its re-check. */
class ReverifyContendedError extends Error {
  readonly code = 'REVERIFY_CONTENDED';
}

/** An error's code when it is one, and never its message. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'UNKNOWN';
}

const NOT_CONFIRMED = (returnsChecked: boolean): PurchaseVerification => ({ verified: false, verifiedOrderId: null, returnsChecked });

export class ReverificationService {
  constructor(private readonly deps: ReverificationDeps) {}

  // --- the decision --------------------------------------------------------------------------------

  async decide(review: ReverifiableReview, trigger: ReverifyTrigger): Promise<PurchaseVerification> {
    const account = await this.deps.customerAccounts().findById(review.customerAccountId);
    if (
      account === null ||
      account.deletedAt != null ||
      account.blockedAt != null ||
      account.anonymizedAt != null ||
      !isUuid(account.organizationId)
    ) {
      return NOT_CONFIRMED(true);
    }
    if (!this.deps.verification.returnsPresent()) return this.#withoutReturns(review);

    const stored = review.verifiedOrderId;
    const storedOnly = trigger === 'settlement' && !review.verified && stored !== null;
    const own = await this.deps.verification.verify(
      { customerAccountId: review.customerAccountId, organizationId: account.organizationId },
      review.productId,
      review.authoredAt,
      storedOnly ? { only: stored } : { prefer: stored },
    );
    // `returns` went away in between: its absence grants nothing.
    if (!own.returnsChecked) return this.#withoutReturns(review);
    if (own.verified || stored === null) return own;

    const order = await this.deps.orders().findById(stored);
    // One of the author's own organisation was already judged by what they may read of it.
    if (order === null || order.organizationId === account.organizationId) return own;
    const counts = await this.deps.verification.verifyStoredOrder(order, review.productId, review.authoredAt, true);
    return counts === true ? { verified: true, verifiedOrderId: stored, returnsChecked: true } : own;
  }

  /** The badge as it is, unless the stored order alone says it no longer counts. */
  async #withoutReturns(review: ReverifiableReview): Promise<PurchaseVerification> {
    if (!review.verified || review.verifiedOrderId === null) return NOT_CONFIRMED(false);
    const order = await this.deps.orders().findById(review.verifiedOrderId);
    if (order === null) return NOT_CONFIRMED(false);
    const counts = await this.deps.verification.verifyStoredOrder(order, review.productId, review.authoredAt, false);
    return counts === false ? NOT_CONFIRMED(false) : { verified: true, verifiedOrderId: review.verifiedOrderId, returnsChecked: false };
  }

  // --- one review ----------------------------------------------------------------------------------

  /**
   * Decides, writes, and after a change decides once more: an order that stopped counting between the
   * decision and the write raised its event before there was a badge to find.
   */
  async reverify(reviewId: string, trigger: ReverifyTrigger): Promise<'changed' | 'unchanged'> {
    let changed = false;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const review = await this.deps.emFactory().fork().findOne(ProductReview, { id: reviewId });
      // Deleted or anonymised meanwhile, or imported: there is no purchase to ask about.
      if (!review?.customerAccountId || review.source !== 'storefront') return changed ? 'changed' : 'unchanged';
      const basis: ReverifiableReview = {
        id: review.id,
        productId: review.productId,
        customerAccountId: review.customerAccountId,
        verified: review.verified,
        verifiedOrderId: review.verifiedOrderId ?? null,
        authoredAt: review.authoredAt,
        version: review.version,
      };
      const decision = await this.decide(basis, trigger);
      const { outcome } = await this.deps.commandBus.run(
        reverifyReviewCommand({ basis, decision, summaries: this.deps.summaries }),
      );
      if (outcome === 'unchanged') return changed ? 'changed' : 'unchanged';
      if (outcome === 'changed') changed = true;
    }
    throw new ReverifyContendedError('A review kept changing while its purchase was re-checked.');
  }

  /** One after the other, each in its own transaction. A failure skips that review only. */
  async reverifyAll(reviewIds: readonly string[], trigger: ReverifyTrigger): Promise<ReverifyReport> {
    let changed = 0;
    let skipped = 0;
    const codes: Record<string, number> = {};
    for (const reviewId of reviewIds) {
      try {
        if ((await this.reverify(reviewId, trigger)) === 'changed') changed += 1;
      } catch (error) {
        rethrowIfModuleDisabled(error);
        skipped += 1;
        const code = codeOf(error);
        codes[code] = (codes[code] ?? 0) + 1;
      }
    }
    if (skipped > 0) {
      this.deps.log.warn(
        { trigger, checked: reviewIds.length, skipped, codes },
        'product_reviews: some purchases could not be re-checked; nothing was changed for them',
      );
    }
    return { checked: reviewIds.length, changed, skipped };
  }

  // --- an event ------------------------------------------------------------------------------------

  /** Every review one order's event is about. */
  async onOrderEvent(request: ReverifyRequest): Promise<ReverifyReport> {
    const reviewIds = request.trigger === 'grant' ? await this.#grantable(request.orderId) : await this.#resting(request);
    return this.reverifyAll(reviewIds, request.trigger);
  }

  /** The reviews that rest on the order; for a settlement, the ones that did as well. */
  async #resting({ orderId, trigger }: ReverifyRequest): Promise<string[]> {
    return this.#ids(
      `select "id" from "product_reviews"
        where "verified_order_id" = ? and "customer_account_id" is not null ${trigger === 'settlement' ? '' : 'and "verified"'}
        order by "id"`,
      [orderId],
    );
  }

  /**
   * The unverified reviews a payment may confirm: of the order's organisation and products, written
   * after it was placed. The stored organisation only selects; the decision asks the account's.
   */
  async #grantable(orderId: string): Promise<string[]> {
    const order = await this.deps.orders().findById(orderId);
    if (order === null) return [];
    const productIds = [...new Set((await this.deps.orders().listItems(orderId)).map((item) => item.productId))].filter(isUuid);
    if (productIds.length === 0) return [];
    return this.#ids(
      `select "id" from "product_reviews"
        where "organization_id" = ? and "product_id" = any(?::uuid[]) and "source" = 'storefront'
          and not "verified" and "customer_account_id" is not null and "authored_at" >= ?
        order by "id"`,
      [order.organizationId, `{${productIds.join(',')}}`, order.placedAt],
    );
  }

  // --- the daily run -------------------------------------------------------------------------------

  /** Whether either pass has a review to ask about. */
  async hasWork(now: Date): Promise<boolean> {
    return (await this.#verifiedDue(now, 1)).length > 0 || (await this.#unverifiedDue(now, 1)).length > 0;
  }

  /** Both passes, each bounded. A check that changes nothing is recorded too, so the next run goes on. */
  async recheck(now: Date, limit = REVERIFY_PASS_LIMIT): Promise<void> {
    await this.reverifyAll(await this.#verifiedDue(now, limit), 'daily');
    await this.reverifyAll(await this.#unverifiedDue(now, limit), 'daily');
  }

  /** Verified by an order: not checked for 30 days, or checked while `returns` was absent. */
  #verifiedDue(now: Date, limit: number): Promise<string[]> {
    const alsoUnchecked = this.deps.verification.returnsPresent() ? 'or not "verified_returns_checked"' : '';
    return this.#ids(
      `select "id" from "product_reviews"
        where "verification_basis" = 'order' and "customer_account_id" is not null
          and ("verified_checked_at" is null or "verified_checked_at" < ? ${alsoUnchecked})
        order by "verified_checked_at" asc nulls first, "id" limit ?`,
      [new Date(now.getTime() - REVERIFY_VERIFIED_AFTER_MS), limit],
    );
  }

  /** Unverified and written in the last 90 days. None while `returns` is absent: nothing is granted then. */
  async #unverifiedDue(now: Date, limit: number): Promise<string[]> {
    if (!this.deps.verification.returnsPresent()) return [];
    return this.#ids(
      `select "id" from "product_reviews"
        where not "verified" and "source" = 'storefront' and "customer_account_id" is not null and "authored_at" >= ?
        order by "verified_checked_at" asc nulls first, "id" limit ?`,
      [new Date(now.getTime() - REVERIFY_UNVERIFIED_WINDOW_MS), limit],
    );
  }

  async #ids(sql: string, params: unknown[]): Promise<string[]> {
    const rows = (await this.deps.emFactory().getConnection().execute(sql, params)) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }
}
