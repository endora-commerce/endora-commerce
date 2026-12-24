import { grossUnitPriceHalfUp, type ProductResolvedPrice, type ProductSummary } from '@endora-commerce/contracts';

/**
 * Issue #3160 — the schema.org `Offer` of a product page: the main price the page shows, and whether
 * it includes VAT.
 *
 * The page leads with the gross in `gross_only` and `both` and with the net in `net_only`
 * (`BaseSalePriceBlock` in the reference storefront). The gross is the one that block shows: the
 * catalogue's net at the product's own VAT rate (`ProductSummary.vatRate`), rounded by
 * `grossUnitPriceHalfUp` — two places for a two-place net, four for a sub-cent one. Without a rate
 * the page shows the net, labelled net, and so does this: never a gross at an assumed rate. Where
 * the viewer is shown no price there is no offer.
 *
 * `valueAddedTaxIncluded` sits on a `UnitPriceSpecification` (schema.org gives it to
 * `PriceSpecification` and its subtypes, not to `Offer`), beside `price` and `priceCurrency`, which
 * stay on the offer itself: that is where search engines read the price.
 */
export function productOfferJsonLd(args: {
  price: ProductSummary['price'];
  displayMode: ProductResolvedPrice['displayMode'] | null | undefined;
  vatRate: number | null | undefined;
  stockIndicator: ProductSummary['stockIndicator'];
}): Record<string, unknown> | null {
  const { price, displayMode, vatRate, stockIndicator } = args;
  if (!price || displayMode === 'none') return null;
  const gross =
    (displayMode === 'gross_only' || displayMode === 'both') &&
    typeof vatRate === 'number' &&
    Number.isFinite(vatRate) &&
    vatRate >= 0 &&
    price.amount >= 0;
  const amount = gross ? Number(grossUnitPriceHalfUp(price.amount, vatRate, 'fraction')) : price.amount;
  return {
    '@type': 'Offer',
    price: amount,
    priceCurrency: price.currency,
    priceSpecification: {
      '@type': 'UnitPriceSpecification',
      price: amount,
      priceCurrency: price.currency,
      valueAddedTaxIncluded: gross,
    },
    availability: stockIndicator === 'out_of_stock' ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
  };
}

/**
 * The product's structured data with the offer {@link productOfferJsonLd} answers for it, replacing
 * any offer it carried. The catalogue read writes it before the product's VAT rate is known, so the
 * offer is the net, marked as net, until the public product route writes it again with the rate.
 * The rate and the price are the viewer's, as the rest of the answer is: an answer naming an
 * Organization is private, and the shareable one is the guest's.
 */
export function withProductOfferJsonLd(product: {
  price: ProductSummary['price'];
  resolvedPrice?: ProductSummary['resolvedPrice'] | undefined;
  vatRate?: number | null | undefined;
  stockIndicator: ProductSummary['stockIndicator'];
  structuredDataJsonLd: Record<string, unknown>;
}): Record<string, unknown> {
  const { offers: _previous, ...rest } = product.structuredDataJsonLd;
  const offer = productOfferJsonLd({
    price: product.price,
    displayMode: product.resolvedPrice?.displayMode,
    vatRate: product.vatRate,
    stockIndicator: product.stockIndicator,
  });
  return offer ? { ...rest, offers: offer } : rest;
}
