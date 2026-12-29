import type { Cart } from '../entities/cart.entity.js';
import type { CartItem } from '../entities/cart-item.entity.js';
import { agreementOf } from './cart-line-pricing.js';

/** An approval nobody had to give: the limit, and the net value of the cart it covered. */
export interface AutomaticCartApproval {
  readonly limit: string;
  readonly amount: string;
  readonly currency: string;
}

/** What of a cart its value is worked out from, its lines aside. */
export type ValuedCart = Pick<
  Cart,
  | 'id'
  | 'organizationId'
  | 'salesChannelId'
  | 'customerAccountId'
  | 'buyingForOrganizationId'
  | 'buyingForTerms'
  | 'appliedPromotionCode'
>;

/** The value of an approved cart, worked out before the transaction that changes it opens. */
export interface CartApprovalValuation {
  /** {@link valuedCartContents} of what was valued; `null` when the cart was not `approved`, so nothing was. */
  readonly contents: string | null;
  /** The approval the limit gives those contents. */
  readonly automatic: AutomaticCartApproval | null;
}

/**
 * What a cart holds as far as its value depends on it: the buyer, the payer, the
 * channel, the coupon and each line with its agreed price. A line's stored price is
 * not part of it, because `CartApprovalLimitService.approvalWithin` asks for the
 * price the line may be ordered at now.
 */
export function valuedCartContents(cart: ValuedCart, items: readonly CartItem[]): string {
  return JSON.stringify([
    cart.id,
    cart.organizationId ?? null,
    cart.salesChannelId ?? null,
    cart.customerAccountId ?? null,
    cart.buyingForOrganizationId ?? null,
    cart.buyingForTerms ?? null,
    cart.appliedPromotionCode ?? null,
    items
      .map((item) => JSON.stringify([item.id, item.productId, item.variantId ?? null, item.quantity, agreementOf(item)]))
      .sort(),
  ]);
}
