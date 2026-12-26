import { describe, expect, it } from 'vitest';
import type { CartLine, PromotionAction } from '@endora-commerce/contracts';
import { linesGross, linesSubtotal } from '../actions/util.js';
import { LineDiscounts } from './line-discounts.js';
import { createPromotionActionRegistry } from './promotion-action-registry.js';

const registry = createPromotionActionRegistry();

function line(productId: string, unit: number, quantity: number, taxRate: number): CartLine {
  return { productId, variantId: null, categoryIds: [], quantity, unitPrice: { amount: unit, currency: 'PLN' }, taxRate };
}

/** Apply the actions one after another, as the engine does; the discount per line. */
function apply(lines: CartLine[], ...actions: PromotionAction[]): number[] {
  const discounts = new LineDiscounts(lines);
  let gross = linesGross(lines);
  for (const action of actions) {
    const result = registry.apply(action, { lines, subtotal: linesSubtotal(lines), grossSubtotal: gross, deliveryTotal: 0, currency: 'PLN' });
    discounts.take(result.discountSubtotalDelta, discounts.weightsOf(result));
    gross = Number((gross - result.discountSubtotalDelta).toFixed(2));
  }
  return discounts.taken;
}

describe('LineDiscounts — which line a discount comes off (#926)', () => {
  const twoRates = [line('a', 100, 1, 0.23), line('b', 50, 1, 0.05)];

  it('takes 10 % of the cart as 10 % of every line', () => {
    expect(apply(twoRates, { type: 'percentage_off_cart', percent: 10 })).toEqual([12.3, 5.25]);
  });

  it('ends at 0.00 on every line with 100 %', () => {
    expect(apply(twoRates, { type: 'percentage_off_cart', percent: 100 })).toEqual([123, 52.5]);
  });

  it('gives the leftover grosz to the largest remainder, a tie to the earlier line', () => {
    const three = [line('a', 1, 1, 0), line('b', 1, 1, 0), line('c', 1, 1, 0)];
    expect(apply(three, { type: 'amount_off_cart', amount: 1, currency: 'PLN' })).toEqual([0.34, 0.33, 0.33]);
  });

  it('keeps a free unit on its own line', () => {
    const lines = [line('a', 100, 2, 0.23), line('b', 50, 1, 0.05)];
    expect(apply(lines, { type: 'buy_x_get_y_free', buyQuantity: 2, freeQuantity: 1, target: 'cheapest' })).toEqual([0, 52.5]);
  });

  it('spreads a second discount by what the first one left', () => {
    const lines = [line('a', 100, 2, 0), line('b', 100, 1, 0)];
    // One unit of `a` is free; 30.00 then falls on 100.00 and 100.00.
    expect(
      apply(lines, { type: 'buy_x_get_y_free', buyQuantity: 2, freeQuantity: 1, target: 'cheapest' }, { type: 'amount_off_cart', amount: 30, currency: 'PLN' }),
    ).toEqual([115, 15]);
  });

  it('moves what an aimed-at line no longer holds to the rest of the cart', () => {
    const discounts = new LineDiscounts([line('a', 10, 1, 0), line('b', 100, 1, 0)]);
    discounts.take(8, [10, 0]);
    discounts.take(10, [10, 0]);
    expect(discounts.taken).toEqual([10, 8]);
  });

  it('spreads an answer per product over the lines of that product by gross', () => {
    const discounts = new LineDiscounts([line('a', 10, 1, 0), line('b', 50, 1, 0), line('a', 10, 3, 0)]);
    discounts.take(
      8,
      discounts.weightsOf({ discountSubtotalDelta: 8, discountDeliveryDelta: 0, perLine: [{ productId: 'a', variantId: null, amount: 8 }] }),
    );
    expect(discounts.taken).toEqual([2, 0, 6]);
  });

  it('settles the cents of rounding line by line within their rate', () => {
    // 3 × 0.33 net at 23 % is 0.99 → 1.22 gross; line by line it is 0.41 × 3 = 1.23.
    const lines = [line('a', 0.33, 1, 0.23), line('b', 0.33, 1, 0.23), line('c', 0.33, 1, 0.23)];
    const taken = apply(lines, { type: 'percentage_off_cart', percent: 100 });
    expect(taken.reduce((a, b) => a + Math.round(b * 100), 0)).toBe(Math.round(linesGross(lines) * 100));
  });

  it('refuses a discount larger than the goods', () => {
    expect(() => new LineDiscounts([line('a', 1, 1, 0)]).take(2)).toThrow(/exceeds/);
  });
});
