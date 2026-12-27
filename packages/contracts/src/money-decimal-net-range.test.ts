import { describe, expect, it } from 'vitest';
import { compareDecimal } from './price-book-decimal.js';
import { grossUnitPriceHalfUp, netRangeOfGrossUnitRange } from './money-decimal.js';

describe('netRangeOfGrossUnitRange', () => {
  it('holds every net price whose gross lies in the range, and little more', () => {
    let seed = 3340;
    const next = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (let i = 0; i < 20_000; i += 1) {
      const rate = [0, 0.05, 0.08, 0.23, 0.255][next(5)]!;
      const net = (next(2) ? next(100_000) / 100 : next(100_000) / 10_000).toFixed(4);
      const gross = grossUnitPriceHalfUp(net, rate, 'fraction');
      const range = netRangeOfGrossUnitRange({ min: gross, max: gross }, rate);
      expect(compareDecimal(range.min!, net), `${net} at ${String(rate)}`).toBeLessThanOrEqual(0);
      expect(compareDecimal(range.max!, net), `${net} at ${String(rate)}`).toBeGreaterThanOrEqual(0);
      expect(Number(range.max) - Number(range.min)).toBeLessThan(0.011);
    }
  });

  it('keeps an open end open, and answers no negative bound', () => {
    expect(netRangeOfGrossUnitRange({ max: '123' }, 0.23)).toEqual({ max: '100.0042' });
    expect(netRangeOfGrossUnitRange({ min: '0' }, 0.23)).toEqual({ min: '0' });
  });
});
