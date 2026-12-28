import { describe, expect, it } from 'vitest';
import type { ProductType } from '@endora-commerce/contracts';
import { grossPriceOrder, listingPriceRange } from './listing-price-range.js';

/** Issue #3438 — when a price sort orders by gross, and what it hands the stored prices. */
describe('grossPriceOrder', () => {
  const rates = new Map<ProductType, number>([['simple', 0.23], ['virtual', 0.05]]);

  it('orders by gross where the types have more than one rate, one without a rate being charged none', () => {
    const range = listingPriceRange({ minPrice: 100, maxPrice: 200 }, rates);
    const gross = grossPriceOrder(rates, range)!;
    expect(gross.order).toEqual({ rates: { simple: 0.23, virtual: 0.05 }, range: { min: '100.0000', max: '200.0000' } });
    expect([gross.grossOf('0.0125', 'simple'), gross.grossOf('0.0125', 'bundle')]).toEqual(['0.015375', '0.0125']);
    expect(grossPriceOrder(rates, undefined)!.order).not.toHaveProperty('range');
  });

  it('leaves the net order where it is the same or the page compares net prices', () => {
    const one = new Map((['simple', 'configurable', 'grouped', 'bundle', 'virtual'] as const).map((type) => [type, 0.23]));
    expect(grossPriceOrder(one, undefined)).toBeNull();
    expect(grossPriceOrder(new Map(), undefined)).toBeNull();
    expect(grossPriceOrder(null, undefined)).toBeNull();
    // Only the types that are charged share one rate; the others are charged none.
    expect(grossPriceOrder(new Map([['simple', 0.23]]), undefined)).not.toBeNull();
  });
});
