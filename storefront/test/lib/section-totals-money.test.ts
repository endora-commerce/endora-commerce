import { describe, expect, it } from 'vitest';
import { orderSectionTotals, quoteSectionTotals } from '../../components/line-groups/GroupedLineRows';
import { grossFromNet } from '../../lib/i18n/money';

/**
 * Issue #417 — the storefront's quote and order summaries in exact decimal
 * arithmetic, under their rules: a quote's VAT on its net total at the quote's
 * one rate; an order's VAT per rate on the sum of its line nets (`vatByRate`,
 * issue #428). On doubles, 0.70 at 5 % showed a VAT of 0.03.
 */
describe('quoteSectionTotals', () => {
  it('takes the VAT half-up on the exact net total, not the binary 0.03 (T1)', () => {
    expect(quoteSectionTotals([{ quantity: 1, agreedUnitPrice: 0.7, desiredUnitPrice: null }], { taxRate: 0.05 })).toEqual({
      count: 1,
      net: 0.7,
      vat: 0.04,
      gross: 0.74,
      vatRows: [{ rate: 0.05, vat: 0.04 }],
    });
  });

  it('falls back to the desired prices on every line', () => {
    expect(
      quoteSectionTotals(
        [
          { quantity: 3, agreedUnitPrice: null, desiredUnitPrice: 0.1 },
          { quantity: 1, agreedUnitPrice: null, desiredUnitPrice: 29.5 },
        ],
        { taxRate: 0.23 },
      ),
    ).toEqual({ count: 2, net: 29.8, vat: 6.85, gross: 36.65, vatRows: [{ rate: 0.23, vat: 6.85 }] });
  });

  // Issue #3166 — a quote that became an order shows the VAT its order was placed with.
  it('takes each line’s own rate where the order charged several, one VAT row per rate', () => {
    const line = (agreedUnitPrice: number, taxRate: number) => ({ quantity: 1, agreedUnitPrice, desiredUnitPrice: null, taxRate });
    expect(quoteSectionTotals([line(100, 0.23), line(50, 0)], { taxRate: 0, taxRateStatus: 'mixed' })).toEqual({
      count: 2,
      net: 150,
      vat: 23,
      gross: 173,
      vatRows: [
        { rate: 0, vat: 0 },
        { rate: 0.23, vat: 23 },
      ],
    });
  });

  it('has a net and no VAT where the order’s rates cannot be read', () => {
    expect(
      quoteSectionTotals([{ quantity: 1, agreedUnitPrice: 100, desiredUnitPrice: null, taxRate: 0 }], {
        taxRate: 0,
        taxRateStatus: 'unknown',
      }),
    ).toEqual({ count: 1, net: 100, vat: null, gross: null, vatRows: [] });
  });
});

describe('orderSectionTotals', () => {
  /** An order line as the reply carries it, its stored `lineTotal` included and ignored. */
  const line = (unitPrice: number, taxRate: number, lineTotal: number) => ({ quantity: 1, unitPrice, taxRate, lineTotal });

  it('takes VAT per rate on the sum of the nets (V2)', () => {
    expect(
      orderSectionTotals([
        line(29.5, 0.23, 36.29),
        line(4.3, 0.05, 4.52),
      ]),
    ).toEqual({ count: 2, net: 33.8, vat: 7.01, gross: 40.81 });
  });

  it('never adds up the line grosses, which may be a cent away (#428, L1)', () => {
    // 36.29 + 4.31 = 40.60; the order's method gives 40.59.
    expect(
      orderSectionTotals([
        line(29.5, 0.23, 36.29),
        line(3.5, 0.23, 4.31),
      ]),
    ).toEqual({ count: 2, net: 33, vat: 7.59, gross: 40.59 });
  });
});

describe('grossFromNet — a negative net (#417)', () => {
  it('rounds half away from zero on the exact product, not the binary double', () => {
    // `-29.5 * 1.23` is the double -36.28499…
    expect(grossFromNet(-29.5, 0.23)).toBe(-36.29);
  });
});
