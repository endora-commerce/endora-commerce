import { describe, expect, it } from 'vitest';
import { isLeftToStockRun, sourceKey } from './stock-run-ownership.js';

const W1 = '00000000-0000-4000-8000-0000000000a1';
const W2 = '00000000-0000-4000-8000-0000000000a2';

/** Issue #3841 — an allocation is left to a stock run per warehouse, never per order alone. */
describe('isLeftToStockRun', () => {
  const sources = new Set([sourceKey('erp', W1)]);

  it('leaves an allocation to the run of a system that confirmed the order and synchronises its warehouse', () => {
    expect(isLeftToStockRun(W1, ['erp'], sources)).toBe(true);
  });

  it('takes an allocation in a warehouse that system does not synchronise', () => {
    expect(isLeftToStockRun(W2, ['erp'], sources)).toBe(false);
  });

  it('takes an allocation of an order no system confirmed', () => {
    expect(isLeftToStockRun(W1, [], sources)).toBe(false);
  });

  it('takes an allocation of an order another system confirmed', () => {
    expect(isLeftToStockRun(W1, ['wms'], sources)).toBe(false);
  });

  it('matches the warehouse whatever the case of its id', () => {
    expect(isLeftToStockRun(W1.toUpperCase(), ['erp'], sources)).toBe(true);
  });
});
