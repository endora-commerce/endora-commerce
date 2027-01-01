import { decimalSum } from '@endora-commerce/contracts';
import type { CartSummary } from './api/cart';

interface Discount {
  amount: number;
  currency: string;
}

export type AppliedCoupon = Discount & { code: string };

/**
 * Issue #4015 — what a cart's discount is made of, for the cart page, the checkout and the approver's page alike:
 *
 * - `coupon`: the code the buyer entered, with what it takes off alone;
 * - `promotion`: what the promotions that apply without a code take off together. They have no name
 *   here: an operator writes it for the team, in one language;
 * - `total`: both together, for a summary that has one row. It carries the code only where the whole
 *   discount is the coupon's.
 *
 * An older backend does not say which promotion applied by the code; the coupon then has the whole.
 */
export function cartDiscounts(cart: { readonly [K in 'discount' | 'appliedPromotions']?: CartSummary[K] | undefined }): {
  coupon: AppliedCoupon | null;
  promotion: Discount | null;
  total: (Discount & { code: string | null }) | null;
} {
  const discount = cart.discount ?? null;
  if (!discount) return { coupon: null, promotion: null, total: null };
  const { code, amount, currency } = discount;
  const automatic = (cart.appliedPromotions ?? []).filter((promotion) => promotion.code === null);
  const withoutCode = code ? Number(decimalSum(0, ...automatic.map((promotion) => promotion.amount))) : amount;
  const promotion = withoutCode > 0 ? { amount: withoutCode, currency } : null;
  return {
    coupon: code ? { code, amount: Math.max(0, Number(decimalSum(amount, -withoutCode))), currency } : null,
    promotion,
    total: promotion ? { ...discount, code: null } : discount,
  };
}
