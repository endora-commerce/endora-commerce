import { describe, expect, it } from 'vitest';
import {
  compareDecimals,
  discountPerLine,
  lineAmountHalfUp,
  moneyDifference,
  moneySum,
  netForGrossAtRate,
  vatByRate,
  type OrderReturnedQuantity,
} from '@endora-commerce/contracts';
import { chargesLeft } from '../../../../packages/modules/invoices/src/backend/services/charges-left.js';
import { correctionAmounts, type CreditedLine } from '../../../../packages/modules/invoices/src/backend/services/corrective-invoice.js';
import { keptGoods } from '../../../../packages/modules/invoices/src/backend/services/kept-quantities.js';
import { orderTotalsMoney } from '../../../../packages/modules/orders/src/backend/services/order-money.js';
import { caseDefaultRefunds, type KeptStateLine } from '../../../../packages/modules/returns/src/backend/domain/refund-math.js';

/**
 * Issue #3406 — a return of an order whose discount is on its lines: what is
 * refunded, the correction of its invoice and an invoice issued only after the
 * return are three readings of one sale, and leave the same amount paid.
 */
interface Line {
  id: string;
  price: string;
  rate: string;
  quantity: number;
  discount: string;
}

const grossOf = (lines: ReadonlyArray<{ net: string; rate: string }>) =>
  moneySum(['0', ...summaryOf(lines).map((r) => r.grossTotal)]);

function summaryOf(lines: ReadonlyArray<{ net: string; rate: string }>) {
  return [...new Set(lines.map((l) => l.rate))].map((taxRate) => {
    const row = vatByRate(lines.filter((l) => l.rate === taxRate), 'fraction');
    const netTotal = moneySum(lines.filter((l) => l.rate === taxRate).map((l) => l.net));
    return { taxRate, netTotal, vatAmount: moneyDifference(row.gross, netTotal), grossTotal: row.gross };
  });
}

interface Charges {
  delivery: string;
  surcharge: string;
}
const NO_CHARGES: Charges = { delivery: '0.00', surcharge: '0.00' };

/** The order as placed, and its invoice: each line's net after its discount, the charges beside them, VAT once per rate. */
function placed(lines: readonly Line[], charges: Charges) {
  const money = orderTotalsMoney({
    lines: lines.map((l) => ({ unitPrice: l.price, quantity: l.quantity, taxRate: l.rate })),
    deliveryTotal: charges.delivery,
    paymentSurcharge: charges.surcharge,
    discountTotal: moneySum(['0', ...lines.map((l) => l.discount)]),
    lineDiscounts: lines.map((l) => l.discount),
  });
  const chargeParts = money.chargeLines.map((c) => ({ ...c, rate: lines.find((l) => compareDecimals(l.rate, c.rate) === 0)!.rate }));
  const invoiced: CreditedLine[] = lines.map((l, i) => {
    const net = moneyDifference(money.lines[i]!.net, money.lines[i]!.discountNet);
    return {
      orderItemId: l.id,
      rate: l.rate,
      net,
      gross: vatByRate([{ net, rate: l.rate }], 'fraction').gross,
      quantity: l.quantity,
      unitNetPrice: l.price,
      discountNet: money.lines[i]!.discountNet,
    };
  });
  const charged = moneySum([money.deliveryTotal, money.paymentSurcharge]);
  return {
    invoiced,
    chargeParts,
    charged,
    total: money.total,
    items: lines.map((l, i) => ({
      id: l.id,
      quantity: l.quantity,
      unitPrice: l.price,
      taxRate: l.rate,
      discountAmount: money.lines[i]!.discountAmount,
      discountNet: money.lines[i]!.discountNet,
    })),
    order: {
      vatMethod: 'per_rate' as const,
      productsPaidTotal: moneyDifference(money.total, charged),
      discountTotal: money.discountTotal,
      charges: chargeParts,
      orderLines: lines.map((l, i) => ({
        orderItemId: l.id,
        unitNetPrice: l.price,
        taxRate: l.rate,
        purchasedQty: l.quantity,
        paidLineAmount: money.lines[i]!.gross,
        returnable: true,
        discountAmount: money.lines[i]!.discountAmount,
      })),
    },
  };
}

/** The returns, one after another: after each, what every document leaves paid. */
function returnAll(lines: readonly Line[], cases: ReadonlyArray<Record<string, number>>, charges = NO_CHARGES) {
  const { invoiced, chargeParts, charged, total: invoiceTotal, items, order } = placed(lines, charges);
  const earlier: KeptStateLine[] = [];
  const earlierLines: CreditedLine[] = [];
  let creditedBefore = '0.00';
  return cases.map((c) => {
    const current = Object.entries(c).map(([orderItemId, quantity]) => ({ orderItemId, quantity }));
    const refunds = caseDefaultRefunds({ ...order, earlier, current });
    current.forEach((l, i) =>
      earlier.push({ ...l, defaultRefundAmount: refunds[i]!.refund, defaultDiscountAmount: refunds[i]!.discount }),
    );
    const total = moneySum(['0', ...refunds.map((r) => r.refund)]);
    const correction = correctionAmounts({
      total,
      originalGross: invoiceTotal,
      creditedBefore,
      perRate: true,
      originalSummary: summaryOf([...invoiced, ...chargeParts]),
      originalCharges: chargeParts,
      originalLines: invoiced,
      earlierLines,
      lines: current.map((l, i) => ({
        amount: refunds[i]!.refund,
        quantity: l.quantity,
        rate: lines.find((x) => x.id === l.orderItemId)!.rate,
        orderItemId: l.orderItemId,
      })),
    });
    current.forEach((l, i) =>
      earlierLines.push({
        orderItemId: l.orderItemId,
        rate: lines.find((x) => x.id === l.orderItemId)!.rate,
        net: correction.lines[i]!.net,
        gross: correction.lines[i]!.gross,
        quantity: l.quantity,
        unitNetPrice: correction.lines[i]!.unitNetPrice,
      }),
    );
    creditedBefore = moneySum([creditedBefore, correction.credited]);
    const returned: OrderReturnedQuantity[] = earlier.map((e) => ({
      orderItemId: e.orderItemId,
      quantity: e.quantity,
      discount: e.defaultDiscountAmount,
      refund: e.defaultRefundAmount,
    }));
    const kept = keptGoods(items, returned, chargeParts).map((k) => ({ net: k.net, rate: k.item.taxRate }));
    const chargesKept = chargesLeft({
      deliveryTotal: charges.delivery,
      paymentSurcharge: charges.surcharge,
      chargeLines: chargeParts,
      refunded: { delivery: '0', surcharge: '0' },
      goods: kept,
    });
    // A rate with no paid goods left, whose charges come to a gross no net gives.
    const unreachable = [...new Set(chargeParts.map((c) => c.rate))].filter((rate) => {
      const own = chargeParts.filter((c) => c.rate === rate).map((c) => c.gross);
      return kept.every((k) => k.rate !== rate || compareDecimals(k.net, 0) === 0) && !netForGrossAtRate(moneySum(own), rate, 'fraction').exact;
    }).length;
    return {
      // What is left paid, the charges included: they were supplied with all the goods.
      refunded: moneyDifference(invoiceTotal, moneySum(['0', ...earlier.map((e) => e.defaultRefundAmount)])),
      corrected: moneyDifference(invoiceTotal, creditedBefore),
      invoicedAfter: grossOf([...kept, ...chargesKept]),
      unreachable,
      charged,
    };
  });
}

const agree = (states: ReturnType<typeof returnAll>, note = '') => {
  for (const s of states) {
    expect(s.corrected, `${note} ${JSON.stringify(states)}`).toBe(s.refunded);
    expect(s.invoicedAfter, `${note} ${JSON.stringify(states)}`).toBe(s.refunded);
  }
};

const discounted = (lines: ReadonlyArray<Omit<Line, 'discount'>>, share: string): Line[] => {
  const nets = lines.map((l) => ({ net: lineAmountHalfUp(l.price, l.quantity), rate: l.rate }));
  const parts = discountPerLine({ lines: nets, discount: lineAmountHalfUp(grossOf(nets), share), unit: 'fraction' });
  return lines.map((l, i) => ({ ...l, discount: parts[i]! }));
};

describe('the documents of a return of a discounted order agree (#3406)', () => {
  it('a 20 % coupon over 5 % and 23 %: the correction takes the refund of the three', () => {
    const lines = discounted(
      [
        { id: 'five', price: '438.88', rate: '0.05', quantity: 4 },
        { id: 'three', price: '3.60', rate: '0.23', quantity: 3 },
      ],
      '0.2',
    );
    agree(returnAll(lines, [{ three: 3 }, { five: 4 }]));
  });

  it('one line free at its rate: the paid one and the free one can both be corrected', () => {
    const lines: Line[] = [
      { id: 'free', price: '40.00', rate: '0.05', quantity: 2, discount: '84.00' },
      { id: 'paid', price: '100.00', rate: '0.23', quantity: 1, discount: '0.00' },
    ];
    agree(returnAll(lines, [{ paid: 1 }, { free: 2 }]));
    agree(returnAll(lines, [{ free: 1 }, { free: 1, paid: 1 }]));
  });

  it('half off four at 27.95: an invoice issued after three came back asks for what is left paid', () => {
    const lines = discounted([{ id: 'a', price: '27.95', rate: '0.23', quantity: 4 }], '0.5');
    agree(returnAll(lines, [{ a: 3 }]));
    agree(returnAll(lines, [{ a: 1 }, { a: 2 }, { a: 1 }]));
  });

  it('three free and one paid at one rate, in either order', () => {
    const lines: Line[] = [
      { id: 'free', price: '312.34', rate: '0.23', quantity: 3, discount: '1152.53' },
      { id: 'paid', price: '9.53', rate: '0.23', quantity: 1, discount: '0.00' },
    ];
    agree(returnAll(lines, [{ paid: 1 }, { free: 3 }]));
    agree(returnAll(lines, [{ free: 1 }, { paid: 1 }, { free: 2 }]));
  });

  it('a surcharge taxed with the goods: one of two at 12.50 net refunds 15.38, the other 15.37', () => {
    const lines: Line[] = [{ id: 'a', price: '12.50', rate: '0.23', quantity: 2, discount: '0.00' }];
    const states = returnAll(lines, [{ a: 1 }, { a: 1 }], { delivery: '0.00', surcharge: '2.50' });
    expect(states.map((s) => s.refunded)).toEqual(['17.87', '2.50']);
    agree(states);
  });

  /** A seeded order with a discount, and all of it returned in random pieces. */
  function randomReturns(next: (n: number) => number, withDiscount = true) {
    const lines = discounted(
      Array.from({ length: 1 + next(4) }, (_, i) => ({
        id: `l${i}`,
        price: (1 + next(40000) / 100).toFixed(2),
        rate: ['0.23', '0.08', '0.05', '0'][next(4)]!,
        quantity: 1 + next(4),
      })),
      withDiscount ? ['0', '0.1', '0.35', '0.8', '1'][next(5)]! : '0',
    );
    // Now and then one line is free by a promotion of its own.
    const free = withDiscount && next(4) === 0 ? next(lines.length) : -1;
    if (free >= 0) {
      const l = lines[free]!;
      const gross = vatByRate([{ net: lineAmountHalfUp(l.price, l.quantity), rate: l.rate }], 'fraction').gross;
      // The others keep their price, or have a discount of their own beside it.
      const halved = next(2) === 0;
      lines.forEach((line, i) => {
        line.discount = i === free ? gross : halved ? lineAmountHalfUp(lineAmountHalfUp(line.price, line.quantity), '0.5') : '0.00';
      });
    }
    const left = new Map(lines.map((l) => [l.id, l.quantity]));
    const cases: Array<Record<string, number>> = [];
    while ([...left.values()].some((q) => q > 0)) {
      const now: Record<string, number> = {};
      for (const [id, q] of left) if (q > 0 && next(2) === 0) now[id] = 1 + next(q);
      if (Object.keys(now).length === 0) continue;
      for (const [id, q] of Object.entries(now)) left.set(id, left.get(id)! - q);
      cases.push(now);
    }
    return { lines, cases };
  }

  const seeded = (seed: number) => {
    let state = seed;
    return (n: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * n);
    };
  };

  it('random orders returned piece by piece: the three agree at every step, and the goods are refunded in full', () => {
    const next = seeded(3406);
    for (let run = 0; run < 1500; run += 1) {
      const { lines, cases } = randomReturns(next);
      const states = returnAll(lines, cases);
      agree(states, JSON.stringify({ lines, cases }));
      expect(states.at(-1)!.refunded).toBe('0.00');
    }
  });

  it('a proforma after a return: the charges alone at a rate come to what was charged there', () => {
    const lines: Line[] = [
      { id: 'a', price: '111.67', rate: '0.05', quantity: 1, discount: '93.80' },
      { id: 'b', price: '229.21', rate: '0.08', quantity: 1, discount: '198.04' },
    ];
    const states = returnAll(lines, [{ a: 1 }, { b: 1 }], { delivery: '5.55', surcharge: '2.50' });
    expect(states.map((s) => s.refunded)).toEqual(['57.56', '8.05']);
    agree(states);
  });

  it('a line that costs 0.01 beside a dear one: the refunds of a case still add up, apart and together', () => {
    for (const price of ['0.01', '0.02']) {
      const lines: Line[] = [
        { id: 'tiny', price, rate: '0.23', quantity: 1, discount: price === '0.02' ? '0.01' : '0.00' },
        { id: 'dear', price: '99.99', rate: '0.23', quantity: 1, discount: '12.35' },
      ];
      for (const cases of [[{ tiny: 1 }, { dear: 1 }], [{ dear: 1 }, { tiny: 1 }], [{ tiny: 1, dear: 1 }]] as Array<Array<Record<string, number>>>) {
        const states = returnAll(lines, cases);
        agree(states, price);
        expect(states.at(-1)!.refunded).toBe('0.00');
      }
    }
  });

  // A line that cost nothing comes back: nothing is refunded, and what is kept must not round up past what was paid.
  it('a free line comes back for 0.00: a proforma stays at the money kept', () => {
    const dear: Line[] = [
      { id: 'a', price: '1597.49', rate: '0.08', quantity: 1, discount: '1725.29' },
      { id: 'b', price: '672.44', rate: '0.08', quantity: 3, discount: '726.23' },
    ];
    const first = returnAll(dear, [{ a: 1 }]);
    expect([first[0]!.refunded, first[0]!.invoicedAfter]).toEqual(['1452.47', '1452.47']);

    const beside: Line[] = [
      { id: 'a', price: '32.0762', rate: '0.08', quantity: 5, discount: '173.21' },
      { id: 'b', price: '78.5188', rate: '0.08', quantity: 1, discount: '50.00' },
    ];
    const second = returnAll(beside, [{ a: 4 }], { delivery: '28.70', surcharge: '0.00' });
    expect([second[0]!.refunded, second[0]!.invoicedAfter]).toEqual(['63.50', '63.50']);
  });

  // No net gives some gross amounts when the VAT is the net times the rate: at 23 %,
  // 5.27. Where a rate has only charges left and they come to such an amount, the later
  // document is a grosz off there. Everywhere else its total is exactly the money kept.
  it.each([
    ['with a discount', 904, true],
    ['without one', 926, false],
  ])('random orders with a delivery and a surcharge, %s: the goods are refunded in full, and the charges stay charged', (_, seed, withDiscount) => {
    const next = seeded(seed);
    for (let run = 0; run < 1500; run += 1) {
      const { lines, cases } = randomReturns(next, withDiscount);
      const charges = { delivery: (next(3000) / 100).toFixed(2), surcharge: ['0.00', '2.50'][next(2)]! };
      const states = returnAll(lines, cases, charges);
      const note = JSON.stringify({ lines, cases, charges });
      for (const state of states) {
        expect(state.corrected, note).toBe(state.refunded);
        const off = Math.round(Math.abs(Number(state.invoicedAfter) - Number(state.refunded)) * 100);
        if (state.unreachable === 0) expect(state.invoicedAfter, note).toBe(state.refunded);
        else expect(off, note).toBeLessThanOrEqual(state.unreachable);
      }
      expect(states.at(-1)!.refunded, note).toBe(states[0]!.charged);
    }
  });
});
