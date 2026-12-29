import type { Translator } from '../i18n/messages';
import { format } from '../i18n/format';
import { formatMoney } from '../i18n/money';
import { readAmount, readCurrency, writeAmount, writeCurrency } from '../url-typed-values';

/** Why a coupon no longer counts, in the words the cart uses when a buyer enters such a code. */
const REASONS = {
  invalid_code: 'commerce.cart.coupon.rejected.invalidCode',
  expired: 'commerce.cart.coupon.rejected.expired',
  below_min_spend: 'commerce.cart.coupon.rejected.belowMinSpend',
  wrong_channel: 'commerce.cart.coupon.rejected.wrongChannel',
  wrong_customer_group: 'commerce.cart.coupon.rejected.wrongCustomerGroup',
  wrong_organization: 'commerce.cart.coupon.rejected.wrongOrganization',
  usage_limit_reached: 'commerce.cart.coupon.rejected.usageLimitReached',
} as const;

/** The shape of a coupon code; anything else is not shown. */
export const COUPON_CODE = /^[A-Z0-9_-]{1,64}$/;

/** The sentence for `reason`, or `''` for one this storefront does not know. */
export function couponRemovedReason(reason: unknown, t: Translator): string {
  return typeof reason === 'string' && Object.hasOwn(REASONS, reason) ? t(REASONS[reason as keyof typeof REASONS]) : '';
}

/** What a page says when the cart it read has just lost its coupon. */
export function couponRemovedText(coupon: { code: string; reason: string }, t: Translator): string {
  return `${format(t('commerce.cart.coupon.autoDropped'), { code: coupon.code })} ${couponRemovedReason(coupon.reason, t)}`.trimEnd();
}

/**
 * Issue #3638 — a refused order whose coupon was taken off the cart. The reason and the new total
 * cross the URL as typed values; the coupon's code goes in a cookie of its own
 * (`setRemovedCouponFlash`), because a URL carries no text a buyer or an operator wrote.
 */
export interface OrderCouponRemoved {
  reason: string;
  total: string;
  currency: string;
  code: string | null;
}

export function classifyCouponRemoved(raw: unknown): OrderCouponRemoved | null {
  if (raw === null || typeof raw !== 'object') return null;
  const details = raw as Record<string, unknown>;
  const total = writeAmount(details['total']);
  const currency = writeCurrency(details['currency']);
  if (total === null || currency === null) return null;
  const { reason, couponCode } = details;
  return {
    reason: typeof reason === 'string' && Object.hasOwn(REASONS, reason) ? reason : 'other',
    total,
    currency,
    code: typeof couponCode === 'string' && COUPON_CODE.test(couponCode) ? couponCode : null,
  };
}

export function couponRemovedFailureHref(removed: OrderCouponRemoved): string {
  return `/checkout/failure?reason=ORDER_COUPON_REMOVED&why=${removed.reason}&total=${removed.total}&currency=${removed.currency}`;
}

/** The failure page's sentence, or `null` when the figures are not in shape. */
export function orderCouponRemovedText(
  query: { why?: unknown; total?: string | undefined; currency?: string | undefined },
  code: string | null,
  t: Translator,
  locale: string,
): string | null {
  const total = readAmount(query.total);
  const currency = readCurrency(query.currency);
  if (total === null || currency === null) return null;
  return [
    code ? format(t('commerce.checkout.couponRemoved.named'), { code }) : t('commerce.error.ORDER_COUPON_REMOVED'),
    couponRemovedReason(query.why, t),
    format(t('commerce.checkout.couponRemoved.total'), { total: formatMoney(total, currency, locale) }),
  ]
    .filter((sentence) => sentence !== '')
    .join(' ');
}
