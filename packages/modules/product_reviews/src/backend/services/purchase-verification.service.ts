import {
  ORDER_STATUS_CANCELLED,
  type OrderProductPurchase,
  type OrderReadPort,
  type OrderRecord,
  type ReturnRefundReadPort,
} from '@endora-commerce/contracts';

/**
 * The verified-purchase rule (`specs/215-product-reviews/` FR-012, research R-5,
 * contracts/ports-and-events.md §1a), composed from two published answers:
 *
 * 1. `orders` answers the author's candidate orders — the ones they may read, placed by the cut-off,
 *    holding the product or a variant of it, not cancelled, and paid, on deferred payment terms or
 *    refunded as a whole — newest first, at most {@link PURCHASE_CANDIDATE_LIMIT};
 * 2. `returns`, when present, answers what came back of each through settled returns.
 *
 * The first candidate of which at least one unit of the product was kept verifies the review, and is
 * the order stored on it. A complaint settled with money, in part or in full, never removes the badge
 * (ruling OQ-7): that customer bought and used the product.
 *
 * **An order refunded as a whole** counts only for a line `returns` holds complaint money for, with a
 * unit not returned. A gateway that gives the whole payment back marks the order refunded and a bank
 * transfer never does, so without this one settled complaint would answer by payment method. Refunded
 * with no complaint, or while `returns` cannot be asked, it does not count.
 *
 * **Called in the author's own customer context.** `orders` pins the read to the customer's
 * Organization under any other scope, so at writing it is the request's context (the coordinator
 * ruling of 2026-12-22; contracts/ports-and-events.md §1). A re-check has no such request; which organisation it asks for, and when it
 * reads one stored order alone ({@link PurchaseVerificationService.verifyStoredOrder}), is
 * `reverification.service.ts`'s to decide.
 *
 * `returns` is a `degrades-without` edge: while it is absent the port is never resolved, nothing
 * counts as returned, and the answer says so (`returnsChecked: false`) so the maintenance run checks
 * again once it is back. Its refusal is never caught.
 */

/** The most candidate orders one evaluation reads (research R-5). */
export const PURCHASE_CANDIDATE_LIMIT = 20;

export interface PurchaseVerification {
  readonly verified: boolean;
  readonly verifiedOrderId: string | null;
  /** False when `returns` was absent, so nothing could be counted as returned. */
  readonly returnsChecked: boolean;
}

export interface PurchaseVerificationAuthor {
  readonly customerAccountId: string;
  readonly organizationId: string;
}

export interface PurchaseVerificationDeps {
  /** `orderReadPort`, resolved per call. */
  readonly orders: () => Pick<OrderReadPort, 'listPurchasesOfProductForCustomer' | 'listItems'>;
  /** Whether `returns` is effectively present, asked before its port is resolved. */
  readonly returnsPresent: () => boolean;
  /** `returnRefundReadPort`, resolved per call and only while `returns` is present. */
  readonly returns: () => Pick<ReturnRefundReadPort, 'listReturnedQuantities' | 'listPriceReductions'>;
}

export interface VerifyOptions {
  /**
   * Asked about by itself and first, so a good badge neither moves nor drops because newer orders
   * fill the list.
   */
  readonly prefer?: string | null;
  /** Only this order may answer. */
  readonly only?: string;
}

/** The units of each order line that came back through settled returns. */
async function returnedUnits(
  returns: Pick<ReturnRefundReadPort, 'listReturnedQuantities'>,
  orderId: string,
): Promise<Map<string, number>> {
  const returned = new Map<string, number>();
  for (const row of await returns.listReturnedQuantities(orderId)) {
    returned.set(row.orderItemId, (returned.get(row.orderItemId) ?? 0) + row.quantity);
  }
  return returned;
}

/** The payment terms of the rule: paid, on deferred terms, or refunded as a whole. */
export function paymentCounts(paymentStatus: string): boolean {
  return paymentStatus === 'paid' || paymentStatus === 'deferred' || paymentStatus === 'refunded';
}

/**
 * The lines of a paid order of which the customer kept a unit. Of one refunded as a whole, only those with
 * complaint money; `null` when only `returns` could tell and it is absent.
 */
export async function keptLines<Line extends { readonly orderItemId: string; readonly quantity: number }>(
  returns: Pick<ReturnRefundReadPort, 'listReturnedQuantities' | 'listPriceReductions'> | null,
  order: { readonly orderId: string; readonly refunded: boolean; readonly lines: readonly Line[] },
): Promise<readonly Line[] | null> {
  if (returns === null) return order.refunded ? null : order.lines;
  const returned = await returnedUnits(returns, order.orderId);
  const kept = order.lines.filter((line) => line.quantity > (returned.get(line.orderItemId) ?? 0));
  if (!order.refunded || kept.length === 0) return kept;
  const compensated = new Set((await returns.listPriceReductions(order.orderId)).map((row) => row.orderItemId));
  return kept.filter((line) => compensated.has(line.orderItemId));
}

export class PurchaseVerificationService {
  constructor(private readonly deps: PurchaseVerificationDeps) {}

  /** Whether `returns` can be asked now. */
  returnsPresent(): boolean {
    return this.deps.returnsPresent();
  }

  async verify(
    author: PurchaseVerificationAuthor,
    productId: string,
    cutOff: Date,
    options: VerifyOptions = {},
  ): Promise<PurchaseVerification> {
    const returnsChecked = this.deps.returnsPresent();
    const customer = { customerAccountId: author.customerAccountId, organizationId: author.organizationId };
    const terms = { placedAtOrBefore: cutOff, includeRefunded: true };
    const first = async (candidates: readonly OrderProductPurchase[]): Promise<PurchaseVerification | null> => {
      for (const candidate of candidates) {
        if ((await this.#counts(candidate, returnsChecked)) === true) {
          return { verified: true, verifiedOrderId: candidate.orderId, returnsChecked };
        }
      }
      return null;
    };
    const stored = options.only ?? options.prefer ?? null;
    if (stored !== null) {
      const named = await this.deps.orders().listPurchasesOfProductForCustomer(customer, productId, { ...terms, limit: 1, orderId: stored });
      const answer = await first(named);
      if (answer !== null) return answer;
    }
    if (options.only === undefined) {
      const newest = await this.deps.orders().listPurchasesOfProductForCustomer(customer, productId, { ...terms, limit: PURCHASE_CANDIDATE_LIMIT });
      const answer = await first(newest.filter((order) => order.orderId !== stored));
      if (answer !== null) return answer;
    }
    return { verified: false, verifiedOrderId: null, returnsChecked };
  }

  /**
   * One order, already read, by the same terms: `null` when it was refunded and `returns` cannot say
   * whether a complaint explains it. It answers nothing about who may read the order.
   */
  async verifyStoredOrder(order: OrderRecord, productId: string, cutOff: Date, returnsChecked: boolean): Promise<boolean | null> {
    const refunded = order.paymentStatus === 'refunded';
    if (order.status === ORDER_STATUS_CANCELLED || order.placedAt > cutOff) return false;
    if (!paymentCounts(order.paymentStatus)) return false;
    const lines = (await this.deps.orders().listItems(order.id))
      .filter((item) => item.productId === productId)
      .map((item) => ({ orderItemId: item.id, quantity: item.quantity }));
    if (lines.length === 0) return false;
    return this.#counts({ orderId: order.id, placedAt: order.placedAt, refunded, lines }, returnsChecked);
  }

  /** Whether a unit of the product was kept; `null` when only `returns` could tell and it is absent. */
  async #counts(order: OrderProductPurchase, returnsChecked: boolean): Promise<boolean | null> {
    const kept = await keptLines(returnsChecked ? this.deps.returns() : null, order);
    return kept === null ? null : kept.length > 0;
  }
}
