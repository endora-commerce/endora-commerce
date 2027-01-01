import { describe, expect, it } from 'vitest';
import {
  compareDecimals,
  discountNetsByLine,
  discountPerLine,
  lineAmountHalfUp,
  moneyDifference,
  moneySum,
  vatByRate,
} from '@endora-commerce/contracts';
import { caseDefaultRefunds, effectiveDefaultRefunds, lineValue, type KeptStateLine, type RefundOrder } from './refund-math.js';

/**
 * Issue #3406 — an order whose discount is on its lines (issue #926) refunds a
 * returned line less that line's own discount, not less a share of the order's.
 */
type Line = { id: string; price: string; rate: string; quantity: number; discount: string };

const orderOf = (lines: readonly Line[]): RefundOrder => {
  const nets = lines.map((l) => ({ net: lineAmountHalfUp(l.price, l.quantity), rate: l.rate }));
  const discountTotal = moneySum(['0', ...lines.map((l) => l.discount)]);
  // What the order charges: the VAT of each rate on the nets the discount leaves.
  const taken = discountNetsByLine(nets.map((n, i) => ({ ...n, discount: lines[i]!.discount })), 'fraction');
  const paid = nets.map((n, i) => ({ rate: n.rate, net: moneyDifference(n.net, taken[i]!) }));
  return {
    vatMethod: 'per_rate',
    productsPaidTotal: moneySum(byRate(paid).map((r) => r.gross)),
    discountTotal,
    orderLines: lines.map((l, i) => ({
      orderItemId: l.id,
      unitNetPrice: l.price,
      taxRate: l.rate,
      purchasedQty: l.quantity,
      paidLineAmount: vatByRate([nets[i]!], 'fraction').gross,
      returnable: true,
      discountAmount: l.discount,
    })),
  };
};

/** Each rate's gross: the VAT is taken once per rate. */
function byRate(nets: ReadonlyArray<{ net: string; rate: string }>): Array<{ rate: string; gross: string }> {
  return [...new Set(nets.map((n) => n.rate))].map((rate) => ({
    rate,
    gross: vatByRate(nets.filter((n) => n.rate === rate), 'fraction').gross,
  }));
}

const back = (order: RefundOrder, current: Record<string, number>, earlier: KeptStateLine[] = []) => {
  const lines = Object.entries(current).map(([orderItemId, quantity]) => ({ orderItemId, quantity }));
  const answers = caseDefaultRefunds({ ...order, earlier, current: lines });
  return Object.fromEntries(lines.map((l, i) => [l.orderItemId, answers[i]!]));
};

const kept = (order: RefundOrder, current: Record<string, number>, earlier: KeptStateLine[] = []): KeptStateLine[] => [
  ...earlier,
  ...Object.entries(back(order, current, earlier)).map(([orderItemId, a]) => ({
    orderItemId,
    quantity: current[orderItemId]!,
    defaultRefundAmount: a.refund,
    defaultDiscountAmount: a.discount,
  })),
];

describe('a return of an order whose discount is on its lines (#3406)', () => {
  const free = orderOf([
    { id: 'free', price: '312.34', rate: '0.23', quantity: 3, discount: '1152.53' },
    { id: 'paid', price: '9.53', rate: '0.23', quantity: 1, discount: '0' },
  ]);

  it('refunds the line that was paid for in full, and nothing for the free one', () => {
    expect(back(free, { paid: 1 })['paid']).toEqual({ refund: '11.72', discount: '0.00' });
    expect(back(free, { free: 3 })['free']).toEqual({ refund: '0.00', discount: '1152.53' });
  });

  it('gives the same in either order, and in one return', () => {
    const paidFirst = kept(free, { paid: 1 });
    expect(back(free, { free: 3 }, paidFirst)['free']).toEqual({ refund: '0.00', discount: '1152.53' });
    const freeFirst = kept(free, { free: 1 });
    expect(back(free, { free: 2 }, freeFirst)['free']!.refund).toBe('0.00');
    expect(back(free, { paid: 1 }, freeFirst)['paid']).toEqual({ refund: '11.72', discount: '0.00' });
    expect(back(free, { free: 3, paid: 1 })).toEqual({
      free: { refund: '0.00', discount: '1152.53' },
      paid: { refund: '11.72', discount: '0.00' },
    });
  });

  it('refunds what the invoice holds at the rate: a 20 % coupon over 5 % and 23 %', () => {
    const lines = [
      { net: lineAmountHalfUp('438.88', 4), rate: '0.05' },
      { net: lineAmountHalfUp('3.60', 3), rate: '0.23' },
    ];
    const discount = quotient20(byRate(lines).map((r) => r.gross));
    const [d5, d23] = discountPerLine({ lines, discount, unit: 'fraction' });
    const order = orderOf([
      { id: 'five', price: '438.88', rate: '0.05', quantity: 4, discount: d5! },
      { id: 'three', price: '3.60', rate: '0.23', quantity: 3, discount: d23! },
    ]);
    const net = moneyDifference(lines[1]!.net, discountNetsByLine(lines.map((l, i) => ({ ...l, discount: [d5!, d23!][i]! })), 'fraction')[1]!);
    const invoiced = vatByRate([{ net, rate: '0.23' }], 'fraction').gross;
    const refund = back(order, { three: 3 })['three']!.refund;
    expect({ refund, invoiced }).toEqual({ refund: '10.61', invoiced: '10.61' });
  });

  it('refunds the discounted goods at one rate when the line at the other rate was free', () => {
    const order = orderOf([
      { id: 'free', price: '40.00', rate: '0.05', quantity: 2, discount: '84.00' },
      { id: 'paid', price: '100.00', rate: '0.23', quantity: 1, discount: '0' },
    ]);
    expect(back(order, { free: 1 })['free']).toEqual({ refund: '0.00', discount: '42.00' });
    expect(back(order, { paid: 1 })['paid']).toEqual({ refund: '123.00', discount: '0.00' });
  });

  it('splits a line named twice in one case by quantity', () => {
    const twice = (order: RefundOrder, id: string, quantities: number[]) =>
      caseDefaultRefunds({ ...order, earlier: [], current: quantities.map((quantity) => ({ orderItemId: id, quantity })) });
    const order = orderOf([{ id: 'a', price: '27.95', rate: '0.23', quantity: 4, discount: '68.76' }]);
    const once = back(order, { a: 3 })['a']!;
    const parts = twice(order, 'a', [1, 2]);
    expect(moneySum(parts.map((p) => p.refund))).toBe(once.refund);
    expect(moneySum(parts.map((p) => p.discount))).toBe(once.discount);
    expect(Number(parts[1]!.refund)).toBeCloseTo(2 * Number(parts[0]!.refund), 1);
    expect(twice(free, 'free', [1, 2]).map((p) => p.refund)).toEqual(['0.00', '0.00']);
  });

  it('bounds a complaint and a later return by what the line itself was paid', () => {
    expect(lineValue(free, 'paid')).toBe('11.72');
    expect(lineValue(free, 'free')).toBe('0.00');
    const ask = (kind: 'return' | 'complaint', id: string, complaints: Array<{ orderItemId: string; amount: string }> = []) =>
      effectiveDefaultRefunds({ ...free, earlier: [], complaints, kind, current: [{ orderItemId: id, quantity: 1 }] })[0]!;
    expect(ask('complaint', 'paid')).toMatchObject({ effective: '11.72', ceiling: '11.72' });
    expect(ask('complaint', 'free')).toMatchObject({ effective: '0.00', ceiling: '0.00' });
    // 5.00 went back on a complaint, so the return refunds the rest and carries no discount.
    expect(ask('return', 'paid', [{ orderItemId: 'paid', amount: '5.00' }])).toMatchObject({
      refund: '6.72',
      discount: '0.00',
      effective: '6.72',
    });
  });

  it('never refunds more than was paid, and exactly that once everything is back', () => {
    let seed = 926;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    for (let run = 0; run < 1500; run += 1) {
      const lines = Array.from({ length: 1 + next(4) }, (_, i) => ({
        id: `l${i}`,
        price: (1 + next(40000) / 100).toFixed(2),
        rate: ['0.23', '0.08', '0.05', '0'][next(4)]!,
        quantity: 1 + next(4),
      }));
      const nets = lines.map((l) => ({ net: lineAmountHalfUp(l.price, l.quantity), rate: l.rate }));
      const goods = moneySum(byRate(nets).map((r) => r.gross));
      const discount = (Number(goods) * [0, 0.1, 0.35, 0.8, 1][next(5)]!).toFixed(2);
      const parts = discountPerLine({ lines: nets, discount, unit: 'fraction' });
      const order = orderOf(lines.map((l, i) => ({ ...l, discount: parts[i]! })));
      let earlier: KeptStateLine[] = [];
      const left = new Map(lines.map((l) => [l.id, l.quantity]));
      while ([...left.values()].some((q) => q > 0)) {
        const now: Record<string, number> = {};
        for (const [id, q] of left) if (q > 0 && next(2) === 0) now[id] = 1 + next(q);
        if (Object.keys(now).length === 0) continue;
        earlier = kept(order, now, earlier);
        for (const [id, q] of Object.entries(now)) left.set(id, left.get(id)! - q);
      }
      const seen = JSON.stringify(lines);
      expect(moneySum(earlier.map((e) => e.defaultRefundAmount)), seen).toBe(order.productsPaidTotal);
      for (const [i, l] of lines.entries()) {
        const carried = moneySum(['0', ...earlier.filter((e) => e.orderItemId === l.id).map((e) => e.defaultDiscountAmount)]);
        expect(compareDecimals(carried, parts[i]!), `${l.id} ${seen}`).toBe(0);
      }
    }
  }, 60_000);
});

/**
 * An order placed before the discount was on its lines stored one amount for
 * the whole order, and which lines a promotion took it from is not on record.
 * Its returns stay as they are: a share by value. Where the lines are certain —
 * one line, or a discount of all the goods — that share is the line's own.
 */
describe('a return of an order placed before the discount was on its lines', () => {
  const old = (lines: readonly Line[], discountTotal: string): RefundOrder => {
    const order = orderOf(lines);
    return {
      ...order,
      discountTotal,
      productsPaidTotal: moneyDifference(order.productsPaidTotal, discountTotal),
      orderLines: order.orderLines.map((l) => ({ ...l, discountAmount: '0' })),
    };
  };
  const two: Line[] = [
    { id: 'a', price: '312.34', rate: '0.23', quantity: 3, discount: '0' },
    { id: 'b', price: '9.53', rate: '0.23', quantity: 1, discount: '0' },
  ];

  it('keeps the share by value', () => {
    const order = old(two, '1152.53');
    expect(back(order, { b: 1 })['b']).toEqual({ refund: '0.12', discount: '11.61' });
  });

  it('is the line\'s own discount where the order has one line, or everything was free', () => {
    expect(back(old([two[0]!], '100.00'), { a: 3 })['a']).toEqual({ refund: '1052.53', discount: '100.00' });
    const all = old(two, '1164.26');
    expect(back(all, { b: 1 })['b']!.refund).toBe('0.00');
    expect(back(all, { a: 3 })['a']!.refund).toBe('0.00');
  });
});

/** 20 % of the goods' gross, half-up. */
function quotient20(grosses: readonly string[]): string {
  return lineAmountHalfUp(moneySum(grosses), '0.2');
}
