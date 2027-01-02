import { describe, expect, it } from 'vitest';
import { formatMoney, formatNumber, formatPercent } from '@endora-commerce/admin-kit/lib';

const NBSP = '\u00a0';

/** Issue #3882 — the panel's language decides the signs, the grouping and where the currency stands. */
describe('formatMoney in the admin language', () => {
  it.each([
    ['pl', 'PLN', 1234.56, `1234,56${NBSP}zł`],
    ['pl', 'PLN', 12345.6, `12${NBSP}345,60${NBSP}zł`],
    ['pl', 'EUR', 1234.56, `1234,56${NBSP}€`],
    ['en', 'PLN', 1234.56, `PLN${NBSP}1,234.56`],
    ['en', 'EUR', 1234.56, '€1,234.56'],
    ['en', 'USD', 0, '$0.00'],
  ])('%s, %s: %s', (language, currency, amount, shown) => {
    expect(formatMoney(amount, currency, language)).toBe(shown);
  });

  it('a negative amount starts with the minus sign, in either language', () => {
    expect(formatMoney(-12.5, 'PLN', 'pl')).toBe(`−12,50${NBSP}zł`);
    expect(formatMoney(-12.5, 'PLN', 'en')).toBe(`−PLN${NBSP}12.50`);
    expect(formatMoney(-12.5, 'EUR', 'en')).toBe('−€12.50');
  });

  it('what rounds to zero has no sign', () => {
    expect(formatMoney(-0, 'PLN', 'pl')).toBe(`0,00${NBSP}zł`);
    expect(formatMoney(-0.001, 'PLN', 'pl')).toBe(`0,00${NBSP}zł`);
  });

  it('a unit price keeps its places', () => {
    expect(formatMoney(0.0125, 'PLN', 'en', { unitPrice: true })).toBe(`PLN${NBSP}0.0125`);
    expect(formatMoney(-0.0125, 'PLN', 'pl', { unitPrice: true })).toBe(`−0,0125${NBSP}zł`);
    expect(formatMoney(1.5, 'PLN', 'pl', { unitPrice: true })).toBe(`1,50${NBSP}zł`);
  });

  it('never leaves a place where a line may break', () => {
    for (const language of ['en', 'pl']) {
      for (const currency of ['PLN', 'EUR', 'USD', 'CHF']) expect(formatMoney(-1234567.89, currency, language)).not.toMatch(/[ \u2009-]/);
    }
  });

  it('without a language it is as before: by the currency', () => {
    expect(formatMoney(-1234.56, 'PLN')).toBe(new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' }).format(-1234.56));
  });
});

describe('formatNumber and formatPercent', () => {
  it('a count is grouped as the language does it', () => {
    expect(formatNumber(12345, 'en')).toBe('12,345');
    expect(formatNumber(12345, 'pl')).toBe(`12${NBSP}345`);
    expect(formatNumber(-3, 'pl')).toBe('−3');
    expect(formatNumber(5.5, 'pl', 2)).toBe('5,5');
  });

  it('a rate is taken as a share, with at most two places and no trailing zeros', () => {
    expect(formatPercent(0.23, 'pl')).toBe('23%');
    expect(formatPercent(0.055, 'pl')).toBe('5,5%');
    expect(formatPercent(0.055, 'en')).toBe('5.5%');
    expect(formatPercent(0.07125, 'en')).toBe('7.13%');
    expect(formatPercent(0, 'en')).toBe('0%');
  });
});
