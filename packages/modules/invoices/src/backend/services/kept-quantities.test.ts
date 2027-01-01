import { describe, expect, it } from 'vitest';
import { moneySum, vatByRate } from '@endora-commerce/contracts';
import { keptDiscount, keptOrderLines, priceAdjustmentLines } from './kept-quantities.js';

/**
 * Issue #435 — an invoice issued after a return lists what the buyer kept
 * (product-owner ruling of 2026-11-07).
 */
const line = (id: string, quantity: number) => ({ id, quantity });

describe('keptOrderLines', () => {
  it('leaves every line as ordered when nothing came back', () => {
    expect(keptOrderLines([line('a', 3), line('b', 1)], [])).toEqual([
      { item: line('a', 3), quantity: 3 },
      { item: line('b', 1), quantity: 1 },
    ]);
  });

  it('takes the returned quantity off a line returned in part', () => {
    expect(keptOrderLines([line('a', 3), line('b', 1)], [{ orderItemId: 'a', quantity: 1, discount: '0.00' }])).toEqual([
      { item: line('a', 3), quantity: 2 },
      { item: line('b', 1), quantity: 1 },
    ]);
  });

  it('drops a line returned in full', () => {
    expect(keptOrderLines([line('a', 3), line('b', 1)], [{ orderItemId: 'b', quantity: 1, discount: '0.00' }])).toEqual([
      { item: line('a', 3), quantity: 3 },
    ]);
  });

  it('sums two returns of one line, and never keeps less than nothing', () => {
    expect(
      keptOrderLines(
        [line('a', 3)],
        [
          { orderItemId: 'a', quantity: 2, discount: '0.00' },
          { orderItemId: 'a', quantity: 2, discount: '0.00' },
        ],
      ),
    ).toEqual([]);
  });

  it('ignores a returned quantity for a line the order does not have', () => {
    expect(keptOrderLines([line('a', 3)], [{ orderItemId: 'z', quantity: 1, discount: '0.00' }])).toEqual([
      { item: line('a', 3), quantity: 3 },
    ]);
  });
});

/** Ruling Q3 of 2026-11-07 — the discount line carries only the kept goods' share. */
describe('keptDiscount', () => {
  const back = (discount: string) => ({ orderItemId: 'a', quantity: 1, discount });

  it('is the order discount when nothing came back', () => {
    expect(keptDiscount('6.94', [])).toBe('6.94');
  });

  it('is the order discount less what the returns carried back', () => {
    expect(keptDiscount('6.94', [back('2.31'), back('2.32')])).toBe('2.31');
  });

  it('is zero when the returns carried it all back, and never negative', () => {
    expect(keptDiscount('6.94', [back('2.31'), back('2.32'), back('2.31')])).toBe('0.00');
    expect(keptDiscount('1.00', [back('2.31')])).toBe('0.00');
  });

  it('is zero for an order without a discount', () => {
    expect(keptDiscount('0.00', [back('0.00')])).toBe('0.00');
  });
});

/**
 * Issue #854, owner ruling of 2026-11-07 — the amount withheld on a return is
 * part of the goods' price, at the goods' VAT rate. Issue #1364 — a complaint
 * settled with money before the invoice is a price reduction of the goods the
 * buyer keeps, at the same rate. Per order line the two are netted: one line
 * per order line, `retained` when what was withheld is more, `price_reduction`
 * when the complaint money is, none when they cancel. Each net comes from the
 * rate row's target (`grossPartsAtRowTarget`).
 */
describe('priceAdjustmentLines', () => {
  const item = (id: string, quantity: number, unitPrice: string, taxRate = '0.2300') => ({ id, quantity, unitPrice, taxRate });
  const back = (orderItemId: string, quantity: number, retained?: string, discount = '0.00') => ({
    orderItemId,
    quantity,
    discount,
    ...(retained !== undefined ? { retained } : {}),
  });
  const complaint = (orderItemId: string, gross: string) => ({ orderItemId, gross });
  const shape = (rows: ReturnType<typeof priceAdjustmentLines>) =>
    rows.map((r) => ({ id: r.item.id, kind: r.kind, kept: r.kept, rate: r.rate, gross: r.gross, net: r.net, exact: r.exact }));

  describe('an amount withheld on a return (#854)', () => {
    it('is empty when nothing was withheld, or the reader says nothing about it', () => {
      const items = [item('a', 3, '10.00')];
      expect(priceAdjustmentLines(items, [back('a', 1, '0.00')], [])).toEqual([]);
      expect(priceAdjustmentLines(items, [back('a', 1)], [])).toEqual([]);
    });

    it('nets the withheld gross against the kept goods at the line rate', () => {
      // Kept 2 × 10.00 + 1 × 20.00 = 40.00 net, 49.20 gross; 2.30 withheld → row 51.50 = 41.87 + 9.63.
      const items = [item('a', 3, '10.00'), item('b', 1, '20.00')];
      expect(shape(priceAdjustmentLines(items, [back('a', 1, '2.30')], []))).toEqual([
        { id: 'a', kind: 'retained', kept: 2, rate: '0.23', gross: '2.30', net: '1.87', exact: true },
      ]);
    });

    it('is the whole gross at the rate when the line came back in full and nothing else is kept there', () => {
      expect(shape(priceAdjustmentLines([item('a', 1, '20.00')], [back('a', 1, '6.15')], []))).toEqual([
        { id: 'a', kind: 'retained', kept: 0, rate: '0.23', gross: '6.15', net: '5.00', exact: true },
      ]);
    });

    it('one line per order line, each at its own rate, in the order of the order', () => {
      const items = [item('a', 2, '10.00'), item('c', 1, '50.00', '0.0800'), item('b', 2, '10.00')];
      expect(
        shape(priceAdjustmentLines(items, [back('b', 1, '1.23'), back('c', 1, '5.40'), back('a', 1, '1.23')], [])),
      ).toEqual([
        { id: 'a', kind: 'retained', kept: 1, rate: '0.23', gross: '1.23', net: '1.00', exact: true },
        { id: 'c', kind: 'retained', kept: 0, rate: '0.08', gross: '5.40', net: '5.00', exact: true },
        { id: 'b', kind: 'retained', kept: 1, rate: '0.23', gross: '1.23', net: '1.00', exact: true },
      ]);
    });

    it('sums two returns of one line', () => {
      expect(shape(priceAdjustmentLines([item('a', 3, '10.00')], [back('a', 1, '1.23'), back('a', 1, '1.23')], []))).toEqual([
        { id: 'a', kind: 'retained', kept: 1, rate: '0.23', gross: '2.46', net: '2.00', exact: true },
      ]);
    });

    it('answers the nearest net when no net carries the row gross (owner ruling E1)', () => {
      expect(shape(priceAdjustmentLines([item('a', 1, '1.00')], [back('a', 1, '0.03')], []))).toEqual([
        { id: 'a', kind: 'retained', kept: 0, rate: '0.23', gross: '0.03', net: '0.02', exact: false },
      ]);
    });

    it('ignores a line the order does not have', () => {
      expect(priceAdjustmentLines([item('a', 1, '1.00')], [back('z', 1, '1.00')], [])).toEqual([]);
    });
  });

  describe('a complaint settled with money before the invoice (#1364)', () => {
    const items = [item('a', 3, '10.00'), item('b', 1, '20.00')];

    it('is a negative line at the goods rate: 12.30 off 61.50 leaves the 23 % row at 49.20 = 40.00 + 9.20', () => {
      expect(shape(priceAdjustmentLines(items, [], [complaint('a', '12.30')]))).toEqual([
        { id: 'a', kind: 'price_reduction', kept: 3, rate: '0.23', gross: '-12.30', net: '-10.00', exact: true },
      ]);
    });

    it('is netted against what a later return withheld on the same line: 7.70 withheld less 20.00 is −12.30', () => {
      // 2 of 3 widgets back after a 20.00 complaint; the ceiling left 16.90 of their 24.60 default.
      expect(shape(priceAdjustmentLines(items, [back('a', 2, '7.70')], [complaint('a', '20.00')]))).toEqual([
        { id: 'a', kind: 'price_reduction', kept: 1, rate: '0.23', gross: '-12.30', net: '-10.00', exact: true },
      ]);
    });

    it('stays a retained line when more was withheld than the complaint refunded', () => {
      expect(shape(priceAdjustmentLines(items, [back('a', 1, '5.00')], [complaint('a', '2.70')]))).toEqual([
        { id: 'a', kind: 'retained', kept: 2, rate: '0.23', gross: '2.30', net: '1.87', exact: true },
      ]);
    });

    it('leaves no line when the two cancel', () => {
      expect(priceAdjustmentLines(items, [back('a', 2, '20.00')], [complaint('a', '20.00')])).toEqual([]);
    });

    it('carries no discount: on a discounted order 8.93 withheld less 20.00 is −11.07 = −9.00 net', () => {
      expect(
        shape(priceAdjustmentLines(items, [back('a', 2, '8.93', '2.46')], [complaint('a', '20.00')])),
      ).toEqual([{ id: 'a', kind: 'price_reduction', kept: 1, rate: '0.23', gross: '-11.07', net: '-9.00', exact: true }]);
    });

    it('takes the rate of the line it names, beside the other rates untouched', () => {
      const mixed = [item('a', 2, '10.00'), item('c', 1, '50.00', '0.0800')];
      expect(shape(priceAdjustmentLines(mixed, [], [complaint('c', '5.40')]))).toEqual([
        { id: 'c', kind: 'price_reduction', kept: 1, rate: '0.08', gross: '-5.40', net: '-5.00', exact: true },
      ]);
    });

    it('sums two complaints of one line, and ignores a line the order does not have', () => {
      expect(
        shape(priceAdjustmentLines(items, [], [complaint('a', '6.15'), complaint('z', '1.00'), complaint('a', '6.15')])),
      ).toEqual([{ id: 'a', kind: 'price_reduction', kept: 3, rate: '0.23', gross: '-12.30', net: '-10.00', exact: true }]);
    });
  });

  // Issue #3406 — a proforma is the money kept: the goods and charges kept, and what was withheld.
  it('places what was withheld beside the charges of its rate, so the document adds up to the cent', () => {
    for (let cents = 1; cents <= 400; cents += 1) {
      const withheld = (cents / 100).toFixed(2);
      const charges = [{ kind: 'delivery' as const, gross: '3.09', net: '2.51', rate: '0.23' }];
      const order = [item('a', 2, '10.03')];
      const [line] = priceAdjustmentLines(order, [back('a', 1, withheld)], [], charges);
      const beside = [{ net: '10.03', rate: '0.23' }, ...charges];
      const before = vatByRate(beside, 'fraction').gross;
      const after = vatByRate([...beside, { net: line!.net, rate: '0.23' }], 'fraction').gross;
      if (line!.exact) expect(after, withheld).toBe(moneySum([before, withheld]));
    }
  });

  it('places it beside charges left alone at the rate, whose own gross no net gives', () => {
    // 5.27 charged and 1.00 withheld: 6.27 has a net, 5.10, though 5.27 has none.
    const charges = [{ kind: 'delivery' as const, gross: '5.27', net: '4.28', rate: '0.23' }];
    const [line] = priceAdjustmentLines([item('a', 1, '10.00')], [back('a', 1, '1.00')], [], charges);
    expect(vatByRate([...charges, { net: line!.net, rate: '0.23' }], 'fraction').gross).toBe('6.27');
  });

  it('makes up at 20 % for a charge counted from its gross, 0.03 as 0.02 and 0.01', () => {
    const charges = [{ kind: 'delivery' as const, gross: '0.03', net: '0.02', rate: '0.2' }];
    const [line] = priceAdjustmentLines([{ ...item('a', 1, '10.00'), taxRate: '0.2' }], [back('a', 1, '1.00')], [], charges);
    expect(vatByRate([...charges, { net: line!.net, rate: '0.2' }], 'fraction').gross).toBe('1.03');
  });
});
