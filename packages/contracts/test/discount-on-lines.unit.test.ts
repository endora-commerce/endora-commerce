import { describe, expect, it } from 'vitest';
import {
  compareDecimals,
  discountNetsByLine,
  discountPerLine,
  lineGrossesPerRate,
  moneyDifference,
  moneySum,
  netForGrossAtRate,
  shareByWeight,
  vatByRate,
} from '../src/money-decimal.js';

const TWO_RATES = [
  { net: '100.00', rate: '0.23' },
  { net: '50.00', rate: '0.05' },
];

/** The discount per line, its nets, and the goods' VAT after it. */
function discounted(lines: ReadonlyArray<{ net: string; rate: string }>, discount: string, answered?: string[]) {
  const gross = discountPerLine({ lines, discount, answered, unit: 'fraction' });
  const nets = discountNetsByLine(lines.map((l, i) => ({ ...l, discount: gross[i]! })), 'fraction');
  const after = vatByRate(lines.map((l, i) => ({ net: moneyDifference(l.net, nets[i]!), rate: l.rate })), 'fraction');
  return { gross, nets, after };
}

describe('shareByWeight', () => {
  it('adds up, gives the leftover cents to the largest remainders and a tie to the earlier share', () => {
    expect(shareByWeight('1.00', ['1', '1', '1'])).toEqual(['0.34', '0.33', '0.33']);
    expect(shareByWeight('0.02', ['1', '5', '4'])).toEqual(['0.00', '0.01', '0.01']);
  });

  it('refuses to share an amount over nothing', () => {
    expect(shareByWeight('0', ['0', '0'])).toEqual(['0.00', '0.00']);
    expect(() => shareByWeight('1', ['0'])).toThrow();
  });
});

describe('a discount on the lines (issue #926)', () => {
  it('takes 10 % of the cart as 10 % of every line, with its VAT', () => {
    const { gross, nets, after } = discounted(TWO_RATES, '17.55');
    expect(gross).toEqual(['12.30', '5.25']);
    expect(nets).toEqual(['10.00', '5.00']);
    expect([after.net, after.vat, after.gross]).toEqual(['135.00', '22.95', '157.95']);
  });

  it('ends at 0.00 with 100 %, and never takes more than the goods cost', () => {
    expect(discounted(TWO_RATES, '175.50').after.gross).toBe('0.00');
    expect(discounted(TWO_RATES, '500.00').gross).toEqual(['123.00', '52.50']);
  });

  it('takes a coupon of 10.00 as 8.13 net at 23 %', () => {
    expect(discounted([{ net: '100.00', rate: '0.23' }], '10.00').nets).toEqual(['8.13']);
  });

  it('keeps the engine’s own answer per line, and spreads one that does not add up', () => {
    expect(discounted(TWO_RATES, '52.50', ['0.00', '52.50']).nets).toEqual(['0.00', '50.00']);
    expect(discounted(TWO_RATES, '17.55', ['0.00', '10.00']).gross).toEqual(['12.30', '5.25']);
    expect(discounted(TWO_RATES, '60.00', ['0.00', '60.00']).gross).toEqual(['42.05', '17.95']);
  });

  it('takes a free line’s whole net, whatever the rest of its rate rounds to', () => {
    const lines = [
      { net: '0.33', rate: '0.23' },
      { net: '19.99', rate: '0.23' },
      { net: '7.77', rate: '0.23' },
    ];
    const free = lineGrossesPerRate(lines, 'fraction')[1]!;
    expect(discounted(lines, free, ['0.00', free, '0.00']).nets[1]).toBe('19.99');
  });

  it('leaves the grosz to the products when a free line stands beside one without a discount', () => {
    // 52.08 free beside 1274.55 at 23 %: 1631.75 less 64.06 is 1567.69, which no net gives.
    const lines = [{ net: '52.08', rate: '0.23' }, { net: '1274.55', rate: '0.23' }];
    const { nets, after } = discounted(lines, '64.06', ['64.06', '0.00']);
    expect(nets).toEqual(['52.08', '0.00']);
    expect(after.gross).toBe('1567.70');
  });

  it('is 0.02 off with four lines each made free by a promotion of its own: accepted, a promised amount is not changed', () => {
    // Each discount is the line's own gross, rounded on its own; one line of 100.00 is paid for.
    const lines = ['23.59', '22.94', '37.72', '14.20', '100.00'].map((net) => ({ net, rate: '0.23' }));
    const free = ['29.02', '28.22', '46.40', '17.47', '0.00'];
    const { gross, nets, after } = discounted(lines, moneySum(free), free);
    expect(gross).toEqual(free);
    expect(nets).toEqual(['23.59', '22.94', '37.72', '14.20', '0.00']);
    expect(after.gross).toBe('123.00');
    expect(moneyDifference(vatByRate(lines, 'fraction').gross, moneySum(free))).toBe('122.98');
  });

  it('never throws, never discounts a line without one, and keeps nothing of a free line, on 20,000 pairs', () => {
    let seed = 64;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const cents = (n: number) => (n / 100).toFixed(2);
    for (let run = 0; run < 20000; run += 1) {
      const rate = ['0.23', '0.08', '0.05'][next(3)]!;
      const lines = [{ net: cents(1 + next(20000)), rate }, { net: cents(1 + next(200000)), rate }];
      const own = vatByRate(lines, 'fraction').lines[0]!.gross;
      const { gross, nets, after } = discounted(lines, own, [own, '0.00']);
      expect(gross).toEqual([own, '0.00']);
      expect(nets).toEqual([lines[0]!.net, '0.00']);
      const asked = moneyDifference(vatByRate(lines, 'fraction').gross, own);
      expect(Math.abs(Number(moneyDifference(after.gross, asked)))).toBeLessThanOrEqual(0.01);
    }
  });

  it('holds on many baskets: the discount adds up, no line below 0.00, the gross exact wherever a net gives it', () => {
    // A fixed sequence (LCG), so a failure repeats.
    let seed = 926;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const cents = (n: number) => (n / 100).toFixed(2);
    const rates = ['0.23', '0.08', '0.05', '0'];
    for (let run = 0; run < 1500; run += 1) {
      const lines = Array.from({ length: 1 + next(5) }, () => ({ net: cents(next(20000)), rate: rates[next(4)]! }));
      const grosses = lineGrossesPerRate(lines, 'fraction');
      const all = Math.round(Number(moneySum(grosses)) * 100);
      const discount = cents(next(all + 1));
      const { gross, nets, after } = discounted(lines, discount);
      expect(moneySum(gross)).toBe(discount);
      gross.forEach((g, i) => expect(compareDecimals(g, grosses[i]!)).toBeLessThanOrEqual(0));
      nets.forEach((n, i) => {
        expect(compareDecimals(n, 0)).toBeGreaterThanOrEqual(0);
        expect(compareDecimals(n, lines[i]!.net)).toBeLessThanOrEqual(0);
      });
      for (const row of vatByRate(lines, 'fraction').rows) {
        const off = moneySum(['0', ...gross.filter((_, i) => vatByRate([lines[i]!], 'fraction').rows[0]!.rate === row.rate)]);
        const target = moneyDifference(row.gross, off);
        expect(after.rows.find((r) => r.rate === row.rate)!.net).toBe(netForGrossAtRate(target, row.rate, 'fraction').net);
      }
    }
  });
});
