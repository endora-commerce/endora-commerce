import { compareDecimals } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { orderTotalsMoney } from './order-money.js';

/**
 * Issue #855 — the order total is never below zero, whatever discount the
 * promotion engine answers. 2 × 19.99 net at 23 % is 49.18 gross; a discount of
 * 60.00 (two stacked promotions of 30.00) must not charge −10.82.
 */
describe('orderTotalsMoney — a discount beyond the goods (issue #855)', () => {
  const lines = [{ unitPrice: '19.99', quantity: 2, taxRate: 0.23 }];

  it('never answers a negative total, VAT or line net', () => {
    const money = orderTotalsMoney({ lines, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: '60.00' });
    expect(compareDecimals(money.total, 0), `total ${money.total}`).toBeGreaterThanOrEqual(0);
    expect(compareDecimals(money.taxTotal, 0), `taxTotal ${money.taxTotal}`).toBeGreaterThanOrEqual(0);
    expect(compareDecimals(money.discountTotal, '49.18'), `discountTotal ${money.discountTotal}`).toBeLessThanOrEqual(0);
  });

  it('does not take a goods discount out of the delivery', () => {
    const money = orderTotalsMoney({ lines, deliveryTotal: '15.00', paymentSurcharge: 0, discountTotal: '60.00' });
    // The whole of what is paid is the delivery. On the VAT line a delivery
    // beside free goods may be a grosz lower (no net gives 15.00 at 23 %,
    // `payableCharges`), but it is never reduced by the goods discount.
    expect(money.total).toBe(money.deliveryTotal);
    expect(compareDecimals(money.deliveryTotal, '14.99')).toBeGreaterThanOrEqual(0);
  });
});
