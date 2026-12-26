import { readCurrency } from './url-typed-values';

/**
 * Issue #3348 — an order is in the channel's own currency whatever currency the buyer chose for the
 * catalogue. Both codes when they differ, for the notice that says so; `null` when they are the same,
 * when none was chosen, or when either is not a currency code (the choice comes from a cookie).
 */
export function orderCurrencyDifference(
  chosen: string | undefined,
  channelDefault: string | undefined,
): { currency: string; chosen: string } | null {
  const selected = readCurrency(chosen);
  const order = readCurrency(channelDefault);
  return selected === null || order === null || selected === order ? null : { currency: order, chosen: selected };
}
