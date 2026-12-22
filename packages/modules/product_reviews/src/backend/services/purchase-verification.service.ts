import type { OrderReadPort, ReturnRefundReadPort } from '@endora-commerce/contracts';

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
 * ruling of 2026-12-22; contracts/ports-and-events.md §1).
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
  readonly orders: () => Pick<OrderReadPort, 'listPurchasesOfProductForCustomer'>;
  /** Whether `returns` is effectively present, asked before its port is resolved. */
  readonly returnsPresent: () => boolean;
  /** `returnRefundReadPort`, resolved per call and only while `returns` is present. */
  readonly returns: () => Pick<ReturnRefundReadPort, 'listReturnedQuantities' | 'listPriceReductions'>;
}

export class PurchaseVerificationService {
  constructor(private readonly deps: PurchaseVerificationDeps) {}

  async verify(author: PurchaseVerificationAuthor, productId: string, cutOff: Date): Promise<PurchaseVerification> {
    const candidates = await this.deps
      .orders()
      .listPurchasesOfProductForCustomer(
        { customerAccountId: author.customerAccountId, organizationId: author.organizationId },
        productId,
        { placedAtOrBefore: cutOff, limit: PURCHASE_CANDIDATE_LIMIT, includeRefunded: true },
      );
    const returnsChecked = this.deps.returnsPresent();
    for (const candidate of candidates) {
      if (candidate.refunded && !returnsChecked) continue;
      const returned = new Map<string, number>();
      if (returnsChecked) {
        for (const row of await this.deps.returns().listReturnedQuantities(candidate.orderId)) {
          returned.set(row.orderItemId, (returned.get(row.orderItemId) ?? 0) + row.quantity);
        }
      }
      let kept = candidate.lines.filter((line) => line.quantity > (returned.get(line.orderItemId) ?? 0));
      if (candidate.refunded && kept.length > 0) {
        const complaints = await this.deps.returns().listPriceReductions(candidate.orderId);
        const compensated = new Set(complaints.map((row) => row.orderItemId));
        kept = kept.filter((line) => compensated.has(line.orderItemId));
      }
      if (kept.length > 0) return { verified: true, verifiedOrderId: candidate.orderId, returnsChecked };
    }
    return { verified: false, verifiedOrderId: null, returnsChecked };
  }
}
