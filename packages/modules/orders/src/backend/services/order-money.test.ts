import { describe, expect, it } from 'vitest';
import { moneySum } from '@endora-commerce/contracts';
import { discountedDelivery, orderAmountRows, orderSummaryNumbers, orderTotalsMoney } from './order-money.js';

/**
 * Issue #417 — an order's amounts in exact decimal arithmetic, under the one
 * VAT method (owner ruling of 2026-10-24, `vatByRate`): per rate, VAT on the
 * sum of the nets at that rate, rounded half-up once; delivery and the
 * surcharge are grosses taxed at the goods' rates (issue #904); the total is
 * the nets after the discount + VAT (issue #926). A line's stored gross
 * (`lineTotal`) is its own rounding, `round(net × (1 + rate))`, informational
 * (owner ruling of 2026-10-24). `specs/pricing/worked-examples.md` §10.17.
 */
const totals = (lines: Array<{ unitPrice: string; quantity: number; taxRate: string | number }>, extra = {}) =>
  orderTotalsMoney({ lines, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0, ...extra });

describe('orderTotalsMoney', () => {
  it('rounds a lone line’s gross half-up on the exact product (G1, T1)', () => {
    expect(totals([{ unitPrice: '29.50', quantity: 1, taxRate: 0.23 }]).lines).toEqual([
      { net: '29.50', gross: '36.29', taxRate: '0.2300', discountAmount: '0.00', discountNet: '0.00' },
    ]);
    const t1 = totals([{ unitPrice: '0.70', quantity: 1, taxRate: 0.05 }]);
    expect([t1.taxTotal, t1.total, t1.lines[0]!.gross]).toEqual(['0.04', '0.74', '0.74']);
  });

  it('takes VAT per rate on the sum of the nets (V2: 7.01, total 40.81 — what the invoice says)', () => {
    const t = totals([
      { unitPrice: '29.50', quantity: 1, taxRate: 0.23 },
      { unitPrice: '4.30', quantity: 1, taxRate: 0.05 },
    ]);
    expect(t).toMatchObject({ subtotal: '33.80', taxTotal: '7.01', total: '40.81' });
    expect(t.lines.map((l) => l.gross)).toEqual(['36.29', '4.52']);
  });

  it('rounds once per rate: three 0.02 lines at 23 % carry 0.01 VAT', () => {
    const line = { unitPrice: '0.02', quantity: 1, taxRate: '0.23' };
    const t = totals([line, line, line]);
    expect([t.subtotal, t.taxTotal, t.total]).toEqual(['0.06', '0.01', '0.07']);
    // Each line shows its own 0.0246 → 0.02; the lines sum to 0.06 beside a 0.07 total.
    expect(t.lines.map((l) => l.gross)).toEqual(['0.02', '0.02', '0.02']);
  });

  it('shows 29.50 at 23 % as 36.29 beside another 23 % line (owner ruling)', () => {
    const t = totals([
      { unitPrice: '29.50', quantity: 1, taxRate: '0.23' },
      { unitPrice: '16.50', quantity: 1, taxRate: '0.23' },
    ]);
    expect([t.taxTotal, t.total]).toEqual(['10.58', '56.58']);
    expect(t.lines.map((l) => l.gross)).toEqual(['36.29', '20.30']);
  });

  it('adds many amounts without a binary residue', () => {
    const t = totals(
      Array.from({ length: 3 }, () => ({ unitPrice: '0.10', quantity: 1, taxRate: 0 })),
      { deliveryTotal: '0.20', discountTotal: '0.30' },
    );
    expect([t.subtotal, t.total]).toEqual(['0.30', '0.20']);
  });
});

/** Issue #904 — delivery and the payment surcharge carry the VAT of the goods. */
describe('orderTotalsMoney — charges at the goods’ rates', () => {
  const at = (net: string, taxRate: number) => ({ unitPrice: net, quantity: 1, taxRate });
  const figures = (t: ReturnType<typeof orderTotalsMoney>) => ({
    net: moneySum([t.subtotal, t.deliveryNet, t.paymentSurchargeNet]),
    vat: t.taxTotal,
    gross: t.total,
  });

  // The table the accountant confirms (specs/pricing/worked-examples.md §10.17).
  it.each([
    ['one rate', [at('100.00', 0.23)], '15.99', '0', '113.00', '25.99', '138.99'],
    ['one rate and a surcharge', [at('29.50', 0.23)], '15.99', '2.50', '44.54', '10.24', '54.78'],
    ['the lower rate only', [at('50.00', 0.08)], '12.30', '0', '61.39', '4.91', '66.30'],
    ['23 % and 8 %', [at('33.35', 0.23), at('9.99', 0.08)], '12.00', '4.50', '57.19', '11.12', '68.31'],
    ['23 % and 5 %', [at('100.00', 0.23), at('50.00', 0.05)], '15.99', '0', '163.75', '27.74', '191.49'],
    ['three rates', [at('40.00', 0.23), at('30.00', 0.08), at('30.00', 0.05)], '19.99', '0', '117.77', '15.33', '133.10'],
    ['an exempt buyer', [at('43.34', 0)], '12.00', '4.50', '59.84', '0.00', '59.84'],
    ['no charge at all', [at('200.00', 0.23)], '0', '0', '200.00', '46.00', '246.00'],
  ])('%s', (_name, lines, deliveryTotal, paymentSurcharge, net, vat, gross) => {
    expect(figures(totals(lines, { deliveryTotal, paymentSurcharge }))).toEqual({ net, vat, gross });
  });

  it('puts the grosz the VAT method leaves on the goods, never on the price the buyer chose', () => {
    const t = totals([at('40.00', 0.23), at('30.00', 0.08), at('30.00', 0.05)], { deliveryTotal: '19.99' });
    expect([t.subtotalGross, t.deliveryTotal, t.total]).toEqual(['113.11', '19.99', '133.10']);
  });

  it('adds up in net and in gross on every order of a sweep', () => {
    let seed = 11;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const amount = (whole: number) => `${next(whole)}.${String(next(100)).padStart(2, '0')}`;
    for (let i = 0; i < 3000; i++) {
      const lines = Array.from({ length: 1 + next(4) }, () => ({
        unitPrice: amount(200),
        quantity: 1 + next(5),
        taxRate: [0.23, 0.08, 0.05, 0][next(4)]!,
      }));
      const deliveryTotal = amount(30);
      const paymentSurcharge = next(2) ? amount(6) : '0';
      const goods = totals(lines);
      const discountTotal = next(2) ? (Number(goods.total) / 3).toFixed(2) : '0';
      const t = totals(lines, { deliveryTotal, paymentSurcharge, discountTotal });
      const context = JSON.stringify({ lines, t });
      expect(moneySum([t.subtotal, t.deliveryNet, t.paymentSurchargeNet, t.taxTotal, `-${t.discountNet}`]), context).toBe(t.total);
      expect(moneySum([t.subtotalGross, t.deliveryTotal, t.paymentSurcharge, `-${t.discountTotal}`]), context).toBe(t.total);
      expect(moneySum(t.vatRows.map((r) => r.vatAmount)), context).toBe(t.taxTotal);
      // One grosz per rate at most, as the VAT method allows.
      expect(Math.abs(Number(t.subtotalGross) - Number(goods.total)), context).toBeLessThan(0.045);
    }
  }, 60_000);

  it('takes the grosz off the charge when the goods are free', () => {
    const t = totals([at('0.00', 0.23)], { paymentSurcharge: '5.27' });
    expect([t.subtotalGross, t.paymentSurcharge, t.paymentSurchargeNet, t.taxTotal, t.total]).toEqual(['0.00', '5.26', '4.28', '0.98', '5.26']);
    expect(t.chargeLines).toEqual([{ kind: 'payment_surcharge', rate: '0.23', gross: '5.26', net: '4.28' }]);
  });

  it('never shows products below 0.00, nor a charge above its price or below 0.00', () => {
    let seed = 5;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let lowered = 0;
    for (let i = 0; i < 4000; i++) {
      // Free products, and some that cost a few grosze.
      const lines = Array.from({ length: 1 + next(4) }, () => ({
        unitPrice: next(3) ? '0.00' : `0.0${next(4)}`,
        quantity: 1 + next(3),
        taxRate: [0.23, 0.08, 0.05, 0][next(4)]!,
      }));
      const asked = {
        deliveryTotal: next(4) ? `${next(20)}.${String(next(100)).padStart(2, '0')}` : '0.00',
        paymentSurcharge: next(4) ? `${next(6)}.${String(next(100)).padStart(2, '0')}` : '0.00',
      };
      const t = totals(lines, asked);
      const context = JSON.stringify({ lines, asked, t });
      const free = lines.every((l) => l.unitPrice === '0.00');
      expect(Number(t.subtotalGross), context).toBeGreaterThanOrEqual(0);
      if (free) expect(t.subtotalGross, context).toBe('0.00');
      for (const kind of ['deliveryTotal', 'paymentSurcharge'] as const) {
        expect(Number(t[kind]), context).toBeGreaterThanOrEqual(0);
        expect(Number(t[kind]), context).toBeLessThanOrEqual(Number(asked[kind]));
      }
      expect(moneySum([t.subtotalGross, t.deliveryTotal, t.paymentSurcharge]), context).toBe(t.total);
      expect(moneySum([t.subtotal, t.deliveryNet, t.paymentSurchargeNet, t.taxTotal]), context).toBe(t.total);
      expect(moneySum(t.chargeLines.map((c) => c.gross)), context).toBe(moneySum([t.deliveryTotal, t.paymentSurcharge]));
      if (t.deliveryTotal !== asked.deliveryTotal || Number(t.paymentSurcharge) !== Number(asked.paymentSurcharge)) lowered++;
    }
    expect(lowered).toBeGreaterThan(100);
  }, 60_000);

  it('shows a charge as entered while there is no line to follow', () => {
    const t = totals([], { deliveryTotal: '15.99' });
    expect(orderSummaryNumbers(t)).toMatchObject({ subtotal: 0, taxTotal: 0, deliveryTotal: 15.99, deliveryNet: 15.99, total: 15.99, vatRows: [] });
  });
});

/** Issue #926 — a discount is a gross amount that lowers the VAT of the lines it is on. */
describe('orderTotalsMoney — the discount', () => {
  const GOODS = [
    { unitPrice: '100.00', quantity: 1, taxRate: 0.23 },
    { unitPrice: '50.00', quantity: 1, taxRate: 0.05 },
  ];

  it('makes every line 10 % cheaper, and the VAT with it', () => {
    const t = totals(GOODS, { discountTotal: '17.55' });
    expect(t).toMatchObject({ subtotal: '150.00', discountTotal: '17.55', discountNet: '15.00', taxTotal: '22.95', total: '157.95' });
    expect(t.lines.map((l) => [l.net, l.gross, l.discountAmount, l.discountNet])).toEqual([
      ['100.00', '123.00', '12.30', '10.00'],
      ['50.00', '52.50', '5.25', '5.00'],
    ]);
  });

  it('ends at 0.00 with the whole value off, and never below', () => {
    expect(totals(GOODS, { discountTotal: '175.50' })).toMatchObject({ taxTotal: '0.00', total: '0.00' });
    expect(totals(GOODS, { discountTotal: '900.00' })).toMatchObject({ discountTotal: '175.50', total: '0.00' });
  });

  it('stays within a grosz per rate of the prices shown, with a discount and both charges', () => {
    // 990.62 × 3 and 650.09 at 23 %, 479.77 off the second, delivery 28.69, surcharge 1.91.
    const t = totals([{ unitPrice: '990.62', quantity: 3, taxRate: 0.23 }, { unitPrice: '650.09', quantity: 1, taxRate: 0.23 }], {
      discountTotal: '479.77',
      lineDiscounts: [0, 479.77],
      deliveryTotal: '28.69',
      paymentSurcharge: '1.91',
    });
    expect(Math.abs(Number(moneySum([t.total, '-4005.83'])))).toBeLessThanOrEqual(0.01);

    let seed = 337;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const amount = (n: number) => (next(n * 100) / 100).toFixed(2);
    for (let i = 0; i < 6000; i++) {
      const lines = Array.from({ length: 1 + next(4) }, () => ({
        unitPrice: next(3) ? `${1 + next(900)}.${String(next(100)).padStart(2, '0')}` : `${next(9)}.${String(1 + next(9998)).padStart(4, '0')}`,
        quantity: 1 + next(7),
        taxRate: [0.23, 0.08, 0.05, 0][next(4)]!,
      }));
      const own = totals(lines).lines.map((l) => l.gross);
      // One line free, another in part, the rest without a discount.
      const lineDiscounts = own.map((g, n) => (n === 0 ? Number(g) : n === 1 ? Math.floor(Number(g) * next(100)) / 100 : 0));
      const discountTotal = moneySum(['0', ...lineDiscounts]);
      const asked = { deliveryTotal: next(4) ? amount(30) : '0', paymentSurcharge: next(2) ? amount(6) : '0' };
      const shown = totals(lines);
      const m = totals(lines, { ...asked, discountTotal, lineDiscounts });
      const context = JSON.stringify({ lines, lineDiscounts, asked, m });
      const rates = new Set(lines.map((l) => l.taxRate)).size;
      const prices = moneySum([shown.total, m.deliveryTotal, m.paymentSurcharge, `-${m.discountTotal}`]);
      expect(Math.round(Math.abs(Number(moneySum([m.total, `-${prices}`]))) * 100), context).toBeLessThanOrEqual(rates);
      if (m.discountTotal === discountTotal && lines.length > 1) expect(m.lines[0]!.discountNet, context).toBe(m.lines[0]!.net);
      expect(moneySum([m.subtotalGross, m.deliveryTotal, m.paymentSurcharge, `-${m.discountTotal}`]), context).toBe(m.total);
      expect(moneySum([m.subtotal, `-${m.discountNet}`, m.deliveryNet, m.paymentSurchargeNet, m.taxTotal]), context).toBe(m.total);
    }
  }, 60_000);

  it('takes the engine’s answer per line', () => {
    const t = totals(GOODS, { discountTotal: '52.50', lineDiscounts: [0, 52.5] });
    expect([t.taxTotal, t.total, t.lines[1]!.discountNet]).toEqual(['23.00', '123.00', '50.00']);
  });

  // Issue #926 — a grosz the discounts left of free goods was sought in the charges, a grosz at a time.
  it.each([
    {
      name: 'free goods with 0.01 left, a delivery and a surcharge',
      lines: [{ unitPrice: '1641.23', quantity: 3, taxRate: 0.05 }, { unitPrice: '0.0189', quantity: 3, taxRate: 0.05 }],
      lineDiscounts: ['5169.87', '0.06'],
      charges: ['24.17', '3.19'],
      paid: ['24.17', '3.19', '27.36'],
    },
    {
      name: 'one free line with 0.01 left and a surcharge',
      lines: [{ unitPrice: '0.04', quantity: 5, taxRate: 0.08 }],
      lineDiscounts: ['0.21'],
      charges: ['0.00', '1.40'],
      paid: ['0.00', '1.40', '1.40'],
    },
    {
      name: '1.00 off goods of 1.01',
      lines: [{ unitPrice: '0.76', quantity: 1, taxRate: 0.23 }, { unitPrice: '0.0123', quantity: 5, taxRate: 0.23 }],
      lineDiscounts: ['0.93', '0.07'],
      charges: ['15.80', '5.39'],
      paid: ['15.80', '5.39', '21.19'],
    },
  ])('charges what was asked beside $name', ({ lines, lineDiscounts, charges, paid }) => {
    const t = totals(lines, { discountTotal: moneySum(lineDiscounts), lineDiscounts, deliveryTotal: charges[0], paymentSurcharge: charges[1] });
    expect([t.deliveryTotal, t.paymentSurcharge, t.total]).toEqual(paid);
  });

  it('takes at most a grosz off the charges, whatever a discount leaves of the goods', () => {
    for (let net = 1; net <= 60; net += 1) {
      for (const taxRate of [0.23, 0.08, 0.05]) {
        const lines = [{ unitPrice: (net / 100).toFixed(2), quantity: 1, taxRate }];
        const goods = Number(totals(lines).total);
        for (let left = 0; left <= 3; left += 1) {
          const discountTotal = Math.max(0, goods - left / 100).toFixed(2);
          const t = totals(lines, { discountTotal, lineDiscounts: [discountTotal], deliveryTotal: '15.80', paymentSurcharge: '5.39' });
          expect(Math.round((21.19 - Number(t.deliveryTotal) - Number(t.paymentSurcharge)) * 100), JSON.stringify({ lines, left })).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('splits the delivery by the goods’ net after the discount', () => {
    const t = totals(GOODS, { discountTotal: '52.50', lineDiscounts: [0, 52.5], deliveryTotal: '15.99' });
    expect(t.chargeLines.map((c) => [Number(c.rate), c.gross])).toEqual([[0.23, '15.99']]);
    expect(t.total).toBe('138.99');
  });
});

describe('discountedDelivery (issue #904, ruling D3 of #926)', () => {
  it('takes a free delivery off the delivery, so it carries no VAT', () => {
    const split = discountedDelivery({ deliveryCost: '15.99', discountTotal: 15.99, deliveryLeft: 0 });
    expect(split).toEqual({ deliveryTotal: '0.00', discountTotal: '0.00' });
    const t = totals([{ unitPrice: '100.00', quantity: 1, taxRate: 0.23 }], split);
    expect([t.taxTotal, t.total, t.chargeLines]).toEqual(['23.00', '123.00', []]);
  });

  it('leaves the discount on the goods where it is', () => {
    expect(discountedDelivery({ deliveryCost: '15.99', discountTotal: 25.99, deliveryLeft: 0 })).toEqual({
      deliveryTotal: '0.00',
      discountTotal: '10.00',
    });
    expect(discountedDelivery({ deliveryCost: '15.99', discountTotal: 10, deliveryLeft: 15.99 })).toEqual({
      deliveryTotal: '15.99',
      discountTotal: '10.00',
    });
  });
});

describe('orderAmountRows — a stored order', () => {
  const items = [{ unitPrice: '100.0000', quantity: 1, taxRate: '0.2300' }];
  it('reads the charges’ nets and the VAT per rate from what the order stored', () => {
    const t = totals([{ unitPrice: '100.00', quantity: 1, taxRate: 0.23 }], { deliveryTotal: '15.99', paymentSurcharge: '2.50' });
    expect(
      orderAmountRows({ ...t, vatMethod: 'per_rate_charges', paymentMethodSnapshot: { additionalPrice: '2.50' } }, items),
    ).toEqual({
      subtotalGross: Number(t.subtotalGross),
      discountNet: 0,
      deliveryNet: 13,
      paymentSurchargeNet: Number(t.paymentSurchargeNet),
      vatRows: t.vatRows,
    });
  });

  it('answers an order placed before with its charges untaxed', () => {
    expect(
      orderAmountRows({ vatMethod: 'per_rate', taxTotal: '23.00', deliveryTotal: '15.99', total: '138.99', chargeLines: null }, items),
    ).toEqual({
      subtotalGross: 123,
      discountNet: 0,
      deliveryNet: 15.99,
      paymentSurchargeNet: 0,
      vatRows: [{ taxRate: 0.23, netTotal: 100, vatAmount: 23, grossTotal: 123 }],
    });
  });

  it('reads the discount’s net from the lines, and an older order’s discount as untaxed', () => {
    const t = totals([{ unitPrice: '100.00', quantity: 1, taxRate: 0.23 }], { discountTotal: '10.00' });
    const discounted = [{ ...items[0]!, discountAmount: '10.00', discountNet: '8.13' }];
    expect(orderAmountRows({ ...t, vatMethod: 'per_rate_discount' }, discounted)).toEqual({
      subtotalGross: 123,
      discountNet: 8.13,
      deliveryNet: 0,
      paymentSurchargeNet: 0,
      vatRows: [{ taxRate: 0.23, netTotal: 91.87, vatAmount: 21.13, grossTotal: 113 }],
    });
    const before = { vatMethod: 'per_rate_charges' as const, taxTotal: '23.00', discountTotal: '10.00', deliveryTotal: '0.00', total: '113.00', chargeLines: [] };
    expect(orderAmountRows(before, items)).toMatchObject({
      subtotalGross: 123,
      discountNet: 10,
      vatRows: [{ taxRate: 0.23, netTotal: 100, vatAmount: 23, grossTotal: 123 }],
    });
  });

  it('answers no rows where they would not add up to the stored VAT', () => {
    const order = { taxTotal: '23.01', deliveryTotal: '0.00', total: '123.01' };
    expect(orderAmountRows({ ...order, vatMethod: 'per_rate' }, items).vatRows).toBeNull();
    expect(orderAmountRows({ ...order, taxTotal: '23.00', vatMethod: null }, items).vatRows).toBeNull();
  });
});
