import type { Translator } from '../i18n/messages';
import { format } from '../i18n/format';
import { readCurrency, writeCurrency } from '../url-typed-values';

const MESSAGES = {
  'ORDER_CURRENCY_MISMATCH.payment': 'commerce.error.ORDER_CURRENCY_MISMATCH.payment_surcharge_currency_mismatch',
  'ORDER_CURRENCY_MISMATCH.delivery': 'commerce.checkout.currencyDelivery',
  'ORDER_CURRENCY_MISMATCH.mixed_prices': 'commerce.checkout.currencyMixed',
  'ORDER_CURRENCY_MISMATCH.off_default_prices': 'commerce.checkout.currencyOffDefault',
} as const;

export interface CheckoutCurrencyMismatch {
  reason: keyof typeof MESSAGES;
  currency: string;
}

/** Classify the API details before any part of them crosses the checkout URL. */
export function classifyCurrencyMismatch(raw: unknown): CheckoutCurrencyMismatch | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const details = raw as Record<string, unknown>;
  const currency = writeCurrency(details.orderCurrency);
  if (currency === null) return null;
  if (details.code === 'payment_surcharge_currency_mismatch' && details.methodType === 'payment') {
    return { reason: 'ORDER_CURRENCY_MISMATCH.payment', currency };
  }
  if ('deliveryMethodCurrency' in details) {
    const delivery = writeCurrency(details.deliveryMethodCurrency);
    return delivery !== null && delivery !== currency ? { reason: 'ORDER_CURRENCY_MISMATCH.delivery', currency } : null;
  }
  const lines: unknown = details.lineCurrencies;
  if (!Array.isArray(lines) || lines.some((line: unknown) => writeCurrency(line) === null)) return null;
  const currencies = new Set<unknown>(lines);
  if (currencies.size > 1) return { reason: 'ORDER_CURRENCY_MISMATCH.mixed_prices', currency };
  if (currencies.size === 1 && !currencies.has(currency)) {
    return { reason: 'ORDER_CURRENCY_MISMATCH.off_default_prices', currency };
  }
  return null;
}

export function isCurrencyMismatchReason(reason: unknown): reason is CheckoutCurrencyMismatch['reason'] {
  return typeof reason === 'string' && Object.hasOwn(MESSAGES, reason);
}

/** The URL supplies display hints only; reject unknown reasons and malformed or repeated currency values. */
export function readCurrencyMismatch(reason: unknown, rawCurrency: unknown): CheckoutCurrencyMismatch | null {
  const currency = typeof rawCurrency === 'string' ? readCurrency(rawCurrency) : null;
  return isCurrencyMismatchReason(reason) && currency !== null ? { reason, currency } : null;
}

export function currencyMismatchText(detail: CheckoutCurrencyMismatch, t: Translator): string {
  return format(t(MESSAGES[detail.reason]), { currency: detail.currency });
}

export function currencyMismatchFailureHref(detail: CheckoutCurrencyMismatch): string {
  return `/checkout/failure?reason=${detail.reason}&currency=${detail.currency}`;
}
