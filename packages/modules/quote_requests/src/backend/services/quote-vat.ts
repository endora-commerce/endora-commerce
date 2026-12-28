import type { CatalogProductReadPort, OrderReadPort, ProductTaxRateResolver, ProductType, QuoteTaxRateStatus } from '@endora-commerce/contracts';

/**
 * The VAT a quote shows (issue #3166).
 *
 * A quote stores net prices and no rate. Until it becomes an order each line shows
 * the rate an order placed now would charge for its product (issue #3290). Once it has
 * become one, it shows the rate stored on that order's lines: a later change of
 * the Organization's VAT status or of a tax rule changes neither the order nor
 * what its quote says about it.
 *
 * "An order placed now" is one its payer pays for (issue #3309): the rate is that of
 * the payer the quote shows ({@link payerShown}), at the country of the address the quote prints
 * for it. While the payer is not shown the rate is the buyer's, so a changed rate does not tell a
 * customer about a payer they are not told of.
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
  readonly payerOrganizationId?: string | null | undefined;
  readonly payerFixedAt?: Date | null | undefined;
  readonly sharedWithCustomer: boolean;
  readonly salesChannelId?: string | null | undefined;
}

/**
 * `specs/199-quote-request-parties/` FR-006, I-5 — whether the quote shows its payer: once it is
 * fixed, and on a draft the customer has not been given. A shared request before its first response
 * shows none, whoever reads it.
 */
export function payerShown(
  quote: Pick<QuoteVatSource, 'payerOrganizationId' | 'payerFixedAt' | 'sharedWithCustomer'>,
): boolean {
  return quote.payerOrganizationId != null && !(quote.sharedWithCustomer && quote.payerFixedAt == null);
}

/** A quote another Organization pays for, as {@link QuoteVatDeps.payerCountries} is asked about it. */
export interface QuotePaidByAnother {
  readonly id: string;
  readonly organizationId: string;
  readonly payerOrganizationId: string;
  readonly salesChannelId: string | null;
}

export interface QuoteVatDeps {
  readonly orders: Pick<OrderReadPort, 'listItemsForOrders'>;
  /** The products' classes, for the present rates. */
  readonly products: Pick<CatalogProductReadPort, 'findByIds'>;
  /** The Organization's present rate of each product class. */
  readonly productTaxRates: ProductTaxRateResolver;
  /**
   * By quote id, the country of the address the quote prints for its payer, `null` when it prints
   * none; no entry for a payer that no longer exists. Asked only about quotes that show another
   * Organization as payer.
   */
  readonly payerCountries: (quotes: readonly QuotePaidByAnother[]) => Promise<ReadonlyMap<string, string | null>>;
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
 * products for all of them, and the present rates once per paying Organization
 * and country that still need them. A product `catalog` no longer has takes the `simple` class,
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

  const paidByAnother = open.flatMap(({ id, organizationId, payerOrganizationId, salesChannelId, ...shown }) =>
    payerOrganizationId != null && payerOrganizationId !== organizationId && payerShown({ payerOrganizationId, ...shown })
      ? [{ id, organizationId, payerOrganizationId, salesChannelId: salesChannelId ?? null }]
      : [],
  );
  const payerCountries = paidByAnother.length > 0 ? await deps.payerCountries(paidByAnother) : new Map<string, string | null>();
  const payerById = new Map(paidByAnother.map((quote) => [quote.id, quote.payerOrganizationId]));
  interface Payer {
    readonly organizationId: string;
    readonly country: string | null;
    readonly types: Set<ProductType>;
  }
  const payers = new Map<string, Payer>();
  const payerKeyOf = new Map<string, string>();
  for (const quote of open) {
    const country = payerCountries.get(quote.id);
    const party =
      country === undefined
        ? { organizationId: quote.organizationId, country: null }
        : { organizationId: payerById.get(quote.id)!, country };
    const key = `${party.organizationId} ${party.country ?? ''}`;
    const payer = payers.get(key) ?? { ...party, types: new Set<ProductType>() };
    const productIds = productIdsOf(quote.id);
    for (const type of productIds.length > 0 ? productIds.map(typeOf) : (['simple'] as const)) payer.types.add(type);
    payers.set(key, payer);
    payerKeyOf.set(quote.id, key);
  }
  const currentRates = new Map<string, Map<ProductType, number>>();
  for (const [key, { organizationId, country, types }] of payers) {
    currentRates.set(
      key,
      await deps.productTaxRates({ organizationId, ...(country === null ? {} : { country }), productTypes: [...types] }),
    );
  }

  const result = new Map<string, QuoteVat>();
  for (const quote of quotes) {
    if (quote.convertedOrderId) {
      result.set(quote.id, vatOfOrderedQuote(productIdsOf(quote.id), linesByOrder.get(quote.convertedOrderId) ?? []));
      continue;
    }
    const rateOf = (type: ProductType): number => currentRates.get(payerKeyOf.get(quote.id)!)!.get(type) ?? 0;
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
