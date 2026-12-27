import { describe, expect, it } from 'vitest';
import {
  chargesByRate,
  discountNetsByLine,
  discountPerLine,
  goodsGrossAfterDiscount,
  lineAmountHalfUp,
  moneyDifference,
  vatByRate,
  type CartLine,
  type PromotionAction,
} from '@endora-commerce/contracts';
import { compareUnitGross, expandUnits, lineGrossExact, linesGross, linesSubtotal, percentOf } from '../actions/util.js';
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
    const taken = discounts.take(result.discountSubtotalDelta, discounts.weightsOf(result));
    gross = Number((gross - taken).toFixed(2));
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

  it('never goes beyond the lines it applies to, and answers what it took', () => {
    const discounts = new LineDiscounts([line('a', 10, 1, 0), line('b', 100, 1, 0)]);
    expect([discounts.take(8, [10, 0]), discounts.take(10, [10, 0]), discounts.take(5, [10, 0])]).toEqual([8, 2, 0]);
    expect(discounts.taken).toEqual([10, 0]);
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

  it('takes no more than the goods cost', () => {
    expect(new LineDiscounts([line('a', 1, 1, 0)]).take(2)).toBe(1);
  });

  it('makes a free line free to the grosz, beside others at its rate, on many carts', () => {
    let seed = 926;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 3000; run += 1) {
      const lines = Array.from({ length: 2 + next(5) }, (_, i) =>
        line(`p${i}`, next(2) ? (1 + next(50000)) / 100 : (1 + next(90000)) / 10000, 1 + next(7), [0.23, 0.08, 0.05][next(3)]!),
      );
      const units = lines.reduce((n, l) => n + l.quantity, 0);
      const freeQuantity = 1 + next(units - 1);
      const context = JSON.stringify({ lines, freeQuantity });
      const free: PromotionAction = { type: 'buy_x_get_y_free', buyQuantity: units - freeQuantity, freeQuantity, target: 'cheapest' };
      const discounts = new LineDiscounts(lines);
      const result = registry.apply(free, { lines, subtotal: linesSubtotal(lines), grossSubtotal: linesGross(lines), deliveryTotal: 0, currency: 'PLN' });
      expect(discounts.take(result.discountSubtotalDelta, discounts.weightsOf(result)), context).toBe(result.discountSubtotalDelta);
      const priced = lines.map((l, i) => ({
        net: lineAmountHalfUp(l.unitPrice.amount, l.quantity),
        rate: l.taxRate!,
        discount: discounts.taken[i]!,
      }));
      const answered = discountPerLine({ lines: priced, discount: result.discountSubtotalDelta, answered: discounts.taken, unit: 'fraction' });
      expect(answered.map(Number), context).toEqual(discounts.taken);
      const nets = discountNetsByLine(priced, 'fraction');
      const freeUnits = expandUnits(lines).sort(compareUnitGross).slice(0, freeQuantity);
      lines.forEach((l, i) => {
        const own = freeUnits.filter((u) => u.line === i).length;
        if (own === l.quantity) expect(nets[i], context).toBe(priced[i]!.net);
        if (own === 0) expect(nets[i], context).toBe('0.00');
      });
    }
  }, 60_000);

  /** The goods as the order stores them: the net each line keeps, and the gross of the goods with and without charges. */
  function settle(lines: CartLine[], taken: number[], charge = '0.00') {
    const priced = lines.map((l, i) => ({ net: lineAmountHalfUp(l.unitPrice.amount, l.quantity), rate: l.taxRate!, discount: taken[i]! }));
    const total = taken.reduce((a, b) => a + Math.round(b * 100), 0) / 100;
    const answered = discountPerLine({ lines: priced, discount: total, answered: taken, unit: 'fraction' });
    const nets = discountNetsByLine(priced.map((l, i) => ({ ...l, discount: answered[i]! })), 'fraction');
    const kept = priced.map((l, i) => ({ net: moneyDifference(l.net, nets[i]!), rate: l.rate }));
    const shown = goodsGrossAfterDiscount(priced, 'fraction');
    const parts = chargesByRate({ goods: kept, goodsGross: shown, charges: [{ kind: 'payment_surcharge', gross: charge }], unit: 'fraction' });
    const all = vatByRate([...kept, ...parts.map((p) => ({ net: p.net, rate: p.rate }))], 'fraction');
    return { answered: answered.map(Number), kept: kept.map((l) => l.net), gross: all.gross, promised: linesGross(lines) - total + Number(charge) };
  }

  it('stacks: a free line takes no further promotion', () => {
    const lines = [line('a', 100, 1, 0.23), line('b', 10.01, 1, 0.23)];
    const discounts = new LineDiscounts(lines);
    expect(discounts.take(12.31, [0, 12.3123])).toBe(12.31);
    expect(discounts.take(1.23, [0, 12.3123])).toBe(0);
    expect(discounts.taken).toEqual([0, 12.31]);
  });

  it('stacks: free units beside a line made free before', () => {
    const lines = [line('a', 3.42, 1, 0.08), line('b', 0.45, 2, 0.08), line('c', 21.76, 2, 0.08), line('d', 8.3, 1, 0.08)];
    const discounts = new LineDiscounts(lines);
    expect(discounts.take(4.67, [3.6936, 0.972, 0, 0])).toBe(4.67);
    expect(discounts.take(0.97, [0, 0.972, 0, 0])).toBe(0);
    expect(settle(lines, discounts.taken).gross).toBe('55.97'); // 60.63 less 4.67 is 55.96, which no net gives
  });

  it('stacks: a coupon that leaves 0.02 leaves it on a line, so a surcharge is not lowered', () => {
    const lines = [line('a', 0.1106, 2, 0.05), line('b', 0.99, 2, 0.05), line('c', 1.29, 2, 0.05), line('d', 8.13, 1, 0.05)];
    const discounts = new LineDiscounts(lines);
    expect([discounts.take(8.54, [0, 0, 0, 8.5365]), discounts.take(5)]).toEqual([8.54, 5]);
    expect(settle(lines, discounts.taken, '2.50').gross).toBe('2.52');
  });

  it('stacks: a line made free by the second promotion keeps nothing', () => {
    const lines = [line('a', 28.51, 3, 0.08), line('b', 1.64, 3, 0.08), line('c', 193.95, 2, 0.08)];
    const discounts = new LineDiscounts(lines);
    expect(discounts.take(92.37, [92.3724, 0, 0])).toBe(92.37);
    expect(discounts.take(480.51, [61.5816, 0, 418.932])).toBe(418.93);
    expect(settle(lines, discounts.taken).kept).toEqual(['0.00', '4.92', '0.00']);
  });

  // Issue #926 — a line the discount empties at its rate gave its share a second time.
  it('stacks: a line emptied at one rate gives its share once, and the rest goes to the other rate', () => {
    const lines = [line('p0', 0.07, 9, 0.08), line('p1', 0.33, 8, 0.08), line('p2', 1017.86, 1, 0.08), line('p0', 52.9582, 8, 0.05), line('p4', 49.64, 2, 0.08)];
    const discounts = new LineDiscounts(lines);
    const p0 = lines.map((l) => (l.productId === 'p0' ? lineGrossExact(l) : 0));
    const result = registry.apply(
      { type: 'buy_x_units_y_free', productId: 'p0', buyUnits: 2, freeUnits: 1 },
      { lines, subtotal: linesSubtotal(lines), grossSubtotal: linesGross(lines), deliveryTotal: 0, currency: 'PLN' },
    );
    expect(discounts.take(result.discountSubtotalDelta, discounts.weightsOf(result))).toBe(0.38);
    expect(discounts.take(222.77, p0)).toBe(222.77);
    expect(discounts.taken).toEqual([0.68, 0, 0, 222.47, 0]);
    expect(settle(lines, discounts.taken).answered).toEqual(discounts.taken);
  });

  it('stacks: every nth unit half off over two rates, after half off one of the lines', () => {
    const lines = [line('p0', 2.3883, 7, 0.23), line('p1', 24.3797, 4, 0), line('p2', 1740.6, 9, 0), line('p3', 58.4503, 7, 0.23)];
    const discounts = new LineDiscounts(lines);
    expect(discounts.take(10.29, [20.5656, 0, 0, 0])).toBe(10.29);
    expect(discounts.take(34.67, [20.5656, 48.7594, 0, 0])).toBe(34.67);
    expect(discounts.taken[0]).toBeLessThanOrEqual(20.57);
    expect(settle(lines, discounts.taken).answered).toEqual(discounts.taken);
  });

  it('holds with two to four stacked promotions, on many carts', () => {
    let seed = 3337;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const off = new Map<string, number>();
    for (let run = 0; run < 4000; run += 1) {
      const rates = next(2) ? [0.23, 0.08, 0.05] : [[0.23, 0.08, 0.05][next(3)]!];
      const lines = Array.from({ length: 1 + next(5) }, (_, i) =>
        line(`p${i}`, next(3) ? (1 + next(next(2) ? 500 : 50000)) / 100 : (1 + next(90000)) / 10000, 1 + next(5), rates[next(rates.length)]!),
      );
      const units = lines.reduce((n, l) => n + l.quantity, 0);
      const discounts = new LineDiscounts(lines);
      const exact = lines.map(lineGrossExact);
      const freed = new Set<number>();
      let gross = linesGross(lines);
      const steps: string[] = [];
      for (let step = 2 + next(3); step > 0; step -= 1) {
        const at = next(lines.length);
        const free = 1 + next(Math.max(1, units - 1));
        const percent = [100, 100, 50, 10, 33.33][next(5)]!;
        const actions: PromotionAction[] = [
          { type: 'percentage_off_cart', percent: percent === 100 ? 20 : percent },
          { type: 'amount_off_cart', amount: (1 + next(2000)) / 100, currency: 'PLN' },
          { type: 'every_nth_product_percent_off', nth: 2 + next(3), percent: percent === 100 ? 25 : percent },
          ...(units > 1
            ? [{ type: 'buy_x_get_y_free', buyQuantity: units - Math.min(free, units - 1), freeQuantity: Math.min(free, units - 1), target: next(2) ? 'cheapest' : 'most_expensive' } as PromotionAction]
            : []),
        ];
        const before = discounts.taken;
        const context = () => JSON.stringify({ lines: lines.map((l) => [l.quantity, l.unitPrice.amount, l.taxRate]), steps, before, after: discounts.taken });
        let took: number;
        let aimed: (i: number) => boolean;
        let whole: (i: number) => boolean;
        if (next(3) === 0) {
          // A percentage off one product, which may be all of it and may stand on two lines, at two rates.
          const also = next(3) === 0 ? next(lines.length) : at;
          const own = lines.filter((_, i) => i === at || i === also);
          const amount = Math.min(gross, percentOf(linesGross(own), percent));
          steps.push(`${percent} % off lines ${at} and ${also}`);
          took = discounts.take(amount, lines.map((_, i) => (i === at || i === also ? exact[i]! : 0)));
          aimed = (i) => i === at || i === also;
          whole = (i) => aimed(i) && percent === 100;
        } else {
          const action = actions[next(actions.length)]!;
          steps.push(JSON.stringify(action));
          const result = registry.apply(action, { lines, subtotal: linesSubtotal(lines), grossSubtotal: gross, deliveryTotal: 0, currency: 'PLN' });
          const weights = discounts.weightsOf(result);
          took = discounts.take(result.discountSubtotalDelta, weights);
          aimed = (i) => !weights || Number(weights[i]) > 0;
          whole = (i) => action.type === 'buy_x_get_y_free' && gross >= result.discountSubtotalDelta && Math.abs(Number(weights![i]) - exact[i]!) < 1e-6;
        }
        const now = discounts.taken;
        const change = now.map((t, i) => Math.round((t - before[i]!) * 100));
        expect(change.reduce((a, b) => a + b, 0), context()).toBe(Math.round(took * 100));
        change.forEach((c, i) => {
          // Never past the line's own gross, but for the rounding of its rate.
          expect(now[i]! * 100, context()).toBeLessThan(exact[i]! * 100 + 1 + lines.length);
          expect(c, context()).toBeGreaterThanOrEqual(0);
          if (c > 0) expect([aimed(i), freed.has(i)], context()).toEqual([true, false]);
          if (whole(i)) freed.add(i);
        });
        gross = Math.round((gross - took) * 100) / 100;
        expect(gross, context()).toBeGreaterThanOrEqual(0);
      }
      const context = JSON.stringify({ lines: lines.map((l) => [l.quantity, l.unitPrice.amount, l.taxRate]), steps, taken: discounts.taken });
      for (const charge of ['0.00', '2.50']) {
        const end = settle(lines, discounts.taken, charge);
        expect(end.answered, context).toEqual(discounts.taken);
        for (const i of freed) expect(end.kept[i], context).toBe('0.00');
        const groszy = Math.abs(Math.round((Number(end.gross) - end.promised) * 100));
        if (groszy > new Set(lines.map((l) => l.taxRate)).size) {
          // The accepted exception: three or more lines made free by separate promotions.
          off.set(context, groszy);
          const zero = end.kept.filter((net, i) => net === '0.00' && discounts.taken[i]! > 0).length;
          expect([zero >= 3, steps.length >= 3], context).toEqual([true, true]);
        }
      }
    }
    expect(off.size).toBeLessThan(5);
  }, 60_000);
});
