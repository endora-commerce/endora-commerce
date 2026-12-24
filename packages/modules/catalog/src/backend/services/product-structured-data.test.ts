import { describe, expect, it } from 'vitest';
import { productOfferJsonLd, withProductOfferJsonLd } from './product-structured-data.js';

/**
 * Issue #3160 — the price in a product's structured data is the main price the page shows: gross in
 * `gross_only` and `both`, net in `net_only`, and it says which one it is. Without a VAT rate it is
 * the net, marked as net; where the page shows no price there is no offer.
 */
describe('productOfferJsonLd (issue #3160)', () => {
  const net = { amount: 14.49, currency: 'PLN' };

  it.each([
    ['gross_only', 17.82, true],
    ['both', 17.82, true],
    ['net_only', 14.49, false],
  ] as const)('%s at 23 %%: price %s, VAT included %s', (displayMode, price, included) => {
    expect(productOfferJsonLd({ price: net, displayMode, vatRate: 0.23, stockIndicator: 'available' })).toEqual({
      '@type': 'Offer',
      price,
      priceCurrency: 'PLN',
      priceSpecification: { '@type': 'UnitPriceSpecification', price, priceCurrency: 'PLN', valueAddedTaxIncluded: included },
      availability: 'https://schema.org/InStock',
    });
  });

  it('rounds the gross as the page does: half-up on the exact product', () => {
    // 16.50 × 1.23 = 20.295; on doubles it is 20.29499…, which `toFixed` makes 20.29.
    const offer = productOfferJsonLd({ price: { amount: 16.5, currency: 'PLN' }, displayMode: 'gross_only', vatRate: 0.23, stockIndicator: null });
    expect(offer?.price).toBe(20.3);
    // A sub-cent net keeps four places, as the page shows it.
    const unit = productOfferJsonLd({ price: { amount: 0.0125, currency: 'PLN' }, displayMode: 'gross_only', vatRate: 0.23, stockIndicator: null });
    expect(unit?.price).toBe(0.0154);
  });

  it.each([null, undefined])('without a VAT rate (%s) states the net, marked as net, never a guessed gross', (vatRate) => {
    const offer = productOfferJsonLd({ price: net, displayMode: 'gross_only', vatRate, stockIndicator: 'available' });
    expect(offer?.price).toBe(14.49);
    expect(offer?.priceSpecification).toMatchObject({ price: 14.49, valueAddedTaxIncluded: false });
  });

  it('a zero rate is a known rate: the gross equals the net and is marked as gross', () => {
    const offer = productOfferJsonLd({ price: net, displayMode: 'gross_only', vatRate: 0, stockIndicator: null });
    expect(offer?.priceSpecification).toMatchObject({ price: 14.49, valueAddedTaxIncluded: true });
  });

  it('no offer where the page shows no price', () => {
    expect(productOfferJsonLd({ price: null, displayMode: 'gross_only', vatRate: 0.23, stockIndicator: null })).toBeNull();
    expect(productOfferJsonLd({ price: net, displayMode: 'none', vatRate: 0.23, stockIndicator: null })).toBeNull();
  });

  it('out of stock is said as before', () => {
    expect(productOfferJsonLd({ price: net, displayMode: 'net_only', vatRate: 0.23, stockIndicator: 'out_of_stock' })?.availability).toBe(
      'https://schema.org/OutOfStock',
    );
  });
});

describe('withProductOfferJsonLd (issue #3160)', () => {
  const base = {
    price: { amount: 14.49, currency: 'PLN' },
    stockIndicator: 'available' as const,
    resolvedPrice: { basePrice: { amount: '14.49', currency: 'PLN' }, salePrice: null, displayMode: 'gross_only' as const },
    structuredDataJsonLd: { '@context': 'https://schema.org/', '@type': 'Product', name: 'Drill', sku: 'D-1', description: '' },
  };

  it('puts the page price into the block and leaves the rest of it alone', () => {
    const out = withProductOfferJsonLd({ ...base, vatRate: 0.23 });
    expect(out).toMatchObject({ '@type': 'Product', name: 'Drill', sku: 'D-1', offers: { price: 17.82 } });
  });

  it('replaces an offer written before the rate was known', () => {
    const first = withProductOfferJsonLd(base);
    expect(first.offers).toMatchObject({ price: 14.49, priceSpecification: { valueAddedTaxIncluded: false } });
    const out = withProductOfferJsonLd({ ...base, vatRate: 0.23, structuredDataJsonLd: first });
    expect(out.offers).toMatchObject({ price: 17.82, priceSpecification: { valueAddedTaxIncluded: true } });
  });

  it('takes the offer away where the viewer is shown no price', () => {
    const withOffer = withProductOfferJsonLd({ ...base, vatRate: 0.23 });
    const out = withProductOfferJsonLd({ ...base, price: null, resolvedPrice: null, vatRate: 0.23, structuredDataJsonLd: withOffer });
    expect(out).not.toHaveProperty('offers');
  });

  it('a product read that resolved no display mode states the net, marked as net', () => {
    const out = withProductOfferJsonLd({ price: base.price, stockIndicator: base.stockIndicator, structuredDataJsonLd: base.structuredDataJsonLd, vatRate: 0.23 });
    expect(out.offers).toMatchObject({ price: 14.49, priceSpecification: { valueAddedTaxIncluded: false } });
  });
});
