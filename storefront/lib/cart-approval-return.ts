import type { CartApprovalReturn, CartSummary } from './api/cart';
import type { MessageKey } from './i18n/messages';

/**
 * Whether the buyer has to send the cart for approval again because it changed after it was
 * approved. A buyer whose role orders without approval has nothing to send, and is told nothing.
 */
export function approvalWithdrawn(cart: Pick<CartSummary, 'approvalReturn' | 'primaryCta'>): boolean {
  return cart.approvalReturn?.cause === 'cart_changed' && cart.primaryCta === 'submit_for_approval';
}

/** The sentence on the cart page of a buyer whose cart lost its approval. */
export const BUYER_RETURN_MESSAGE: Record<CartApprovalReturn['cause'], MessageKey> = {
  coupon_dropped: 'commerce.cart.approval.couponDropped',
  prices_updated: 'commerce.cart.approval.pricesUpdated',
  cart_changed: 'commerce.cart.approval.withdrawn',
};

/** The sentence on the approver's page of the same cart. */
export const APPROVER_RETURN_MESSAGE: Record<CartApprovalReturn['cause'], MessageKey> = {
  coupon_dropped: 'account.orgCart.couponDropped',
  prices_updated: 'account.orgCart.pricesUpdated',
  cart_changed: 'account.orgCart.cartChanged',
};

/** The `{code}` those sentences name, where they name one. */
export function returnedCoupon(back: CartApprovalReturn): { code: string } {
  return { code: back.cause === 'coupon_dropped' ? back.code : '' };
}
