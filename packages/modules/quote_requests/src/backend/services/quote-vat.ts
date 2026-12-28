import type { CatalogProductReadPort, OrderReadPort, ProductTaxRateResolver, ProductType, QuoteTaxRateStatus } from '@endora-commerce/contracts';

/**
 * The VAT a quote shows (issue #3166).
 *
 * A quote stores net prices and no rate. Until it becomes an order each line shows
 * the rate an order placed now would charge for its product (issue #3290). Once it has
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
  /** The products' classes, for the present rates. */
  readonly products: Pick<CatalogProductReadPort, 'findByIds'>;
  /** The Organization's present rate of each product class. */
  readonly productTaxRates: ProductTaxRateResolver;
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
  return rateByProduct.size === 0 ? UNKNOWN_VAT : vatOfRates(rateByProduct);
}

/** One rate on every product is the quote's rate; several are each line's own. */
function vatOfRates(rateByProduct: ReadonlyMap<string, number>): QuoteVat {
  const rates = new Set(rateByProduct.values());
  if (rates.size === 1) return singleRateVat([...rates][0]!);
  return { status: 'mixed', taxRate: 0, rateOf: (productId) => rateByProduct.get(productId) ?? 0 };
}

/**
 * The VAT of each quote, by its id: one read of the order lines and one of the
 * products for all of them, and the present rates once per Organization that
 * still needs them. A product `catalog` no longer has takes the `simple` class,
 * as placement does; so does a quote with no line, which has one rate to show.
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

  const open = quotes.filter((quote) => !quote.convertedOrderId);
  const openProductIds = [...new Set(open.flatMap((quote) => productIdsOf(quote.id)))];
  const products = openProductIds.length > 0 ? await deps.products.findByIds(openProductIds) : [];
  const typeById = new Map(products.map((product) => [product.id, product.type]));
  const typeOf = (productId: string): ProductType => typeById.get(productId) ?? 'simple';
  const typesByOrganization = new Map<string, Set<ProductType>>();
  for (const quote of open) {
    const types = typesByOrganization.get(quote.organizationId) ?? new Set<ProductType>();
    const productIds = productIdsOf(quote.id);
    for (const type of productIds.length > 0 ? productIds.map(typeOf) : (['simple'] as const)) types.add(type);
    typesByOrganization.set(quote.organizationId, types);
  }
  const currentRates = new Map<string, Map<ProductType, number>>();
  for (const [organizationId, types] of typesByOrganization) {
    currentRates.set(organizationId, await deps.productTaxRates({ organizationId, productTypes: [...types] }));
  }

  const result = new Map<string, QuoteVat>();
  for (const quote of quotes) {
    if (quote.convertedOrderId) {
      result.set(quote.id, vatOfOrderedQuote(productIdsOf(quote.id), linesByOrder.get(quote.convertedOrderId) ?? []));
      continue;
    }
    const rateOf = (type: ProductType): number => currentRates.get(quote.organizationId)!.get(type) ?? 0;
    const productIds = productIdsOf(quote.id);
    result.set(
      quote.id,
      productIds.length > 0
        ? vatOfRates(new Map(productIds.map((id) => [id, rateOf(typeOf(id))])))
        : singleRateVat(rateOf('simple')),
    );
  }
  return result;
}
