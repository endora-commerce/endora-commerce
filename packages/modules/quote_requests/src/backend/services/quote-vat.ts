import type { OrderReadPort, QuoteTaxRateStatus } from '@endora-commerce/contracts';

/**
 * The VAT a quote shows (issue #3166).
 *
 * A quote stores net prices and no rate. Until it becomes an order it shows the
 * buyer's present rate, the one an order placed now would charge. Once it has
 * become one, it shows the rate stored on that order's lines: a later change of
 * the Organization's VAT status or of a tax rule changes neither the order nor
 * what its quote says about it.
 */
export interface QuoteVat {
  readonly status: QuoteTaxRateStatus;
  /** The quote's one rate, a fraction; `0` unless `status` is `single`. */
  readonly taxRate: number;
  /** The rate of a line of this product; `0` when `status` is `unknown`. */
  readonly rateOf: (productId: string) => number;
}

export interface QuoteVatSource {
  readonly id: string;
  readonly organizationId: string;
  readonly convertedOrderId?: string | null | undefined;
}

export interface QuoteVatDeps {
  readonly orders: Pick<OrderReadPort, 'listItemsForOrders'>;
  /** The Organization's present rate, a fraction. */
  readonly currentRate: (organizationId: string) => Promise<number>;
}

export const singleRateVat = (taxRate: number): QuoteVat => ({ status: 'single', taxRate, rateOf: () => taxRate });

const UNKNOWN_VAT: QuoteVat = { status: 'unknown', taxRate: 0, rateOf: () => 0 };

/**
 * What the order's lines say about the quote's. One rate on the whole order is
 * the quote's rate, whichever of its lines were ordered. With several, each
 * product takes the rate it was ordered at (the order rates a line by its
 * product), and a product the order does not hold, or holds at two rates,
 * leaves the quote's VAT unknown rather than guessed.
 */
export function vatOfOrderedQuote(
  productIds: readonly string[],
  orderLines: ReadonlyArray<{ readonly productId: string; readonly taxRate: string }>,
): QuoteVat {
  const rates = new Set(orderLines.map((line) => Number(line.taxRate)));
  if (rates.size === 0) return UNKNOWN_VAT;
  if (rates.size === 1) return singleRateVat([...rates][0]!);

  const ratesByProduct = new Map<string, Set<number>>();
  for (const line of orderLines) {
    const known = ratesByProduct.get(line.productId) ?? new Set<number>();
    known.add(Number(line.taxRate));
    ratesByProduct.set(line.productId, known);
  }
  const rateByProduct = new Map<string, number>();
  for (const productId of productIds) {
    const known = ratesByProduct.get(productId);
    if (known?.size !== 1) return UNKNOWN_VAT;
    rateByProduct.set(productId, [...known][0]!);
  }
  const quoted = new Set(rateByProduct.values());
  if (quoted.size === 0) return UNKNOWN_VAT;
  if (quoted.size === 1) return singleRateVat([...quoted][0]!);
  return { status: 'mixed', taxRate: 0, rateOf: (productId) => rateByProduct.get(productId) ?? 0 };
}

/**
 * The VAT of each quote, by its id: one read of the order lines for all of
 * them, and the present rate once per Organization that still needs it.
 */
export async function readQuoteVat(
  deps: QuoteVatDeps,
  quotes: readonly QuoteVatSource[],
  productIdsOf: (quoteId: string) => readonly string[],
): Promise<Map<string, QuoteVat>> {
  const orderIds = [...new Set(quotes.flatMap((quote) => (quote.convertedOrderId ? [quote.convertedOrderId] : [])))];
  const orderLines = orderIds.length > 0 ? await deps.orders.listItemsForOrders(orderIds) : [];
  const linesByOrder = new Map<string, typeof orderLines>();
  for (const line of orderLines) {
    const lines = linesByOrder.get(line.orderId);
    if (lines) lines.push(line);
    else linesByOrder.set(line.orderId, [line]);
  }

  const currentRates = new Map<string, number>();
  const result = new Map<string, QuoteVat>();
  for (const quote of quotes) {
    if (quote.convertedOrderId) {
      result.set(quote.id, vatOfOrderedQuote(productIdsOf(quote.id), linesByOrder.get(quote.convertedOrderId) ?? []));
      continue;
    }
    let rate = currentRates.get(quote.organizationId);
    if (rate === undefined) {
      rate = await deps.currentRate(quote.organizationId);
      currentRates.set(quote.organizationId, rate);
    }
    result.set(quote.id, singleRateVat(rate));
  }
  return result;
}
