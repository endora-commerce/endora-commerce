import { describe, expect, it } from 'vitest';
import { moneySum, type OrderReturnContext, type OrderReturnContextLine } from '@endora-commerce/contracts';
import type { ReturnCase } from '../entities/return-case.entity.js';
import { caseCharges, caseDefaults, takenFromWithdrawal, withdrawalUnits, type OrderCases } from './default-refund-service.js';

/**
 * A consumer withdraws from units a complaint was about (issue #905). What the customer gets for the
 * order in the end, reductions and refunds together, is what they paid for it: never more, never less.
 */
type Resolution = 'refund' | 'credit' | 'replacement' | 'repair' | null;
interface Filed {
  kind: 'return' | 'complaint';
  resolution?: Resolution;
  status?: string;
  withdrawal?: boolean;
  /** `[line, quantity, approved?, default?]` */
  lines: ReadonlyArray<readonly [string, number, string?, string?]>;
  delivery?: string;
}

const line = (id: string, purchasedQty: number, paidLineAmount: number): OrderReturnContextLine =>
  ({
    orderItemId: id,
    productId: `product-${id}`,
    name: id.toUpperCase(),
    purchasedQty,
    paidUnitAmount: paidLineAmount / purchasedQty,
    paidLineAmount,
    unitNetPrice: (paidLineAmount / purchasedQty).toFixed(2),
    taxRate: '0.0000',
    returnableAtPurchase: true,
  }) as OrderReturnContextLine;

const order = (lines: OrderReturnContextLine[], discount = 0): OrderReturnContext =>
  ({
    vatMethod: 'per_rate',
    lines,
    productsPaidTotal: (lines.reduce((sum, l) => sum + l.paidLineAmount, 0) - discount).toFixed(2),
    discountTotal: discount.toFixed(2),
    deliveryTotal: '15.00',
    paymentSurcharge: '2.50',
  }) as OrderReturnContext;

function history(filed: readonly Filed[]): OrderCases {
  const cases = filed.map(
    (f, i) =>
      ({
        id: `case-${i}`,
        kind: f.kind,
        resolutionType: f.resolution ?? null,
        statusCode: f.status ?? 'submitted',
        consumerWithdrawal: f.withdrawal ?? false,
        submittedAt: new Date(Date.UTC(2026, 11, 1 + i)),
        approvedDeliveryRefund: f.delivery ?? '0.00',
        approvedSurchargeRefund: '0.00',
      }) as ReturnCase,
  );
  const items = filed.flatMap((f, i) =>
    f.lines.map(([orderItemId, quantity, approved = '0.00', byDefault = approved]) => ({
      returnCaseId: `case-${i}`,
      orderItemId,
      quantity,
      approvedRefundAmount: approved,
      defaultRefundAmount: byDefault,
      defaultDiscountAmount: '0.00',
    })),
  );
  return { cases, items } as unknown as OrderCases;
}

const complaint = (resolution: Resolution, ...lines: Filed['lines']): Filed => ({ kind: 'complaint', resolution, lines });
const left = (context: OrderReturnContext, filed: readonly Filed[]) => {
  const units = withdrawalUnits(context, history(filed));
  const taken = takenFromWithdrawal(context, units);
  return Object.fromEntries(context.lines.map((l) => [l.orderItemId, l.purchasedQty - taken.get(l.orderItemId)!]));
};
const refunds = (context: OrderReturnContext, filed: readonly Filed[], current: ReadonlyArray<readonly [string, number]>, consumerWithdrawal = true) =>
  caseDefaults({
    context,
    history: history(filed),
    basis: 'provisional',
    kind: 'return',
    consumerWithdrawal,
    current: current.map(([orderItemId, quantity]) => ({ orderItemId, quantity })),
  });
const proposed = (...args: Parameters<typeof refunds>) => refunds(...args).map((r) => r.proposed);
const completes = (context: OrderReturnContext, filed: readonly Filed[], current: ReadonlyArray<readonly [string, number]>, consumerWithdrawal = true) =>
  caseCharges({
    context,
    history: history(filed),
    basis: 'provisional',
    kind: 'return',
    consumerWithdrawal,
    current: current.map(([orderItemId, quantity]) => ({ orderItemId, quantity })),
    isPersonal: true,
    withinWindow: true,
  }).delivery.default === '15.00';
/** A withdrawal as it is stored once filed: what it proposed, over the goods' default. */
const withdrew = (context: OrderReturnContext, before: readonly Filed[], current: ReadonlyArray<readonly [string, number]>): Filed => {
  const r = refunds(context, before, current);
  return { kind: 'return', withdrawal: true, resolution: 'refund', lines: current.map(([id, q], i) => [id, q, r[i]!.proposed, r[i]!.refund] as const) };
};

describe('which units may still be withdrawn from', () => {
  const two = order([line('a', 2, 200)]);

  it.each([
    ['rejected', { ...complaint(null, ['a', 1]), status: 'rejected' }, 2],
    ['cancelled', { ...complaint(null, ['a', 1]), status: 'cancelled' }, 2],
    ['settled by a replacement', complaint('replacement', ['a', 1]), 2],
    ['settled by a repair', complaint('repair', ['a', 1]), 2],
    ['settled by a price reduction', complaint('refund', ['a', 1, '10.00']), 2],
    ['settled by a reduction as store credit', complaint('credit', ['a', 1, '10.00']), 2],
    ['settled with the whole price', complaint('refund', ['a', 1, '100.00']), 1],
    ['not settled yet', complaint(null, ['a', 1]), 1],
  ] as const)('a unit whose complaint was %s', (_name, filed, expected) => {
    expect(left(two, [filed])).toEqual({ a: expected });
  });

  it('keeps every unit of a live return taken, also one that was replaced or repaired', () => {
    for (const resolution of [null, 'refund', 'replacement', 'repair'] as const) {
      expect(left(two, [{ kind: 'return', resolution, lines: [['a', 1, '100.00']] }])).toEqual({ a: 1 });
    }
  });

  it('says how many units are in an open complaint and how many were refunded in full', () => {
    const units = withdrawalUnits(order([line('a', 3, 300)]), history([complaint(null, ['a', 1]), complaint('refund', ['a', 1, '100.00'])]));
    expect(units.get('a')).toMatchObject({ withdrawable: 1, underComplaint: 1, refundedInFull: 1 });
  });

  it('has nothing left on a line whose reductions add up to its price', () => {
    expect(left(order([line('a', 1, 100)]), [complaint('refund', ['a', 1, '60.00']), complaint('refund', ['a', 1, '40.00'])])).toEqual({ a: 0 });
  });
});

describe('what a withdrawal gives back', () => {
  it('shares a reduction over its units: 90.00 now, 90.00 for the second, 200.00 in all', () => {
    const context = order([line('a', 2, 200)]);
    const reduced = complaint('refund', ['a', 2, '20.00']);
    expect(proposed(context, [reduced], [['a', 1]])).toEqual(['90.00']);
    const first = withdrew(context, [reduced], [['a', 1]]);
    expect(proposed(context, [reduced, first], [['a', 1]])).toEqual(['90.00']);
    expect(proposed(context, [reduced], [['a', 2]])).toEqual(['180.00']);
    // The operator may still approve what the ceiling leaves, and then the last unit bears it.
    expect(refunds(context, [reduced], [['a', 1]])[0]).toMatchObject({ refund: '100.00', effective: '100.00' });
    const raised: Filed = { ...first, lines: [['a', 1, '100.00', '100.00']] };
    expect(proposed(context, [reduced, raised], [['a', 1]])).toEqual(['80.00']);
    // What was withheld for wear stays withheld.
    const worn: Filed = { ...first, lines: [['a', 1, '60.00', '100.00']] };
    expect(proposed(context, [reduced, worn], [['a', 1]])).toEqual(['90.00']);
  });

  it('gives the last unit what the rounding left', () => {
    const context = order([line('a', 3, 300)]);
    const filed: Filed[] = [complaint('credit', ['a', 3, '20.00'])];
    const each: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      each.push(...proposed(context, filed, [['a', 1]]));
      filed.push(withdrew(context, filed, [['a', 1]]));
    }
    expect(each).toEqual(['93.34', '93.34', '93.32']);
    expect(moneySum(each)).toBe('280.00');
  });

  it('takes units without a reduction first, with a replacement on the same line', () => {
    const context = order([line('a', 2, 200)]);
    const filed = [complaint('replacement', ['a', 1]), complaint('refund', ['a', 1, '10.00'])];
    expect(proposed(context, filed, [['a', 1]])).toEqual(['100.00']);
    expect(proposed(context, [...filed, withdrew(context, filed, [['a', 1]])], [['a', 1]])).toEqual(['90.00']);
    expect(proposed(context, filed, [['a', 2]])).toEqual(['190.00']);
  });

  it('counts two complaints about one unit, a repair and then a reduction', () => {
    const context = order([line('a', 1, 100)]);
    const filed = [complaint('repair', ['a', 1]), complaint('refund', ['a', 1, '30.00'])];
    expect(left(context, filed)).toEqual({ a: 1 });
    expect(proposed(context, filed, [['a', 1]])).toEqual(['70.00']);
  });

  it('takes a reduction off its own line, with a coupon on the order', () => {
    // 100.00 and 300.00 less a coupon of 40.00: the customer paid 90.00 and 270.00.
    const context = order([line('a', 1, 100), line('b', 1, 300)], 40);
    const reduced = complaint('refund', ['a', 1, '15.00']);
    expect(proposed(context, [reduced], [['a', 1], ['b', 1]])).toEqual(['75.00', '270.00']);
    expect(proposed(context, [reduced], [['b', 1]])).toEqual(['270.00']);
    expect(proposed(context, [reduced, withdrew(context, [reduced], [['b', 1]])], [['a', 1]])).toEqual(['75.00']);
  });

  it('lets no other return change: the same history, without the withdrawal', () => {
    const context = order([line('a', 1, 100), line('b', 1, 300)]);
    const reduced = complaint('refund', ['a', 1, '15.00']);
    const before = refunds(context, [reduced], [['a', 1], ['b', 1]], false);
    expect(before.map((r) => r.proposed)).toEqual(before.map((r) => r.effective));
    expect(refunds(context, [], [['a', 1]], true)).toEqual(refunds(context, [], [['a', 1]], false));
  });
});

describe('the whole order', () => {
  const context = order([line('a', 2, 200), line('b', 1, 50)]);

  it('gives back delivery and surcharge once the replaced and the reduced units are withdrawn from', () => {
    const filed = [complaint('replacement', ['a', 1]), complaint('refund', ['b', 1, '10.00'])];
    const all = [['a', 2], ['b', 1]] as const;
    expect(proposed(context, filed, all)).toEqual(['200.00', '40.00']);
    expect(completes(context, filed, all)).toBe(true);
    expect(completes(context, filed, [['a', 2]])).toBe(false);
  });

  it('counts units refunded in full as back, and units in an open complaint as not', () => {
    const rest = [['a', 1], ['b', 1]] as const;
    expect(completes(context, [complaint('refund', ['a', 1, '100.00'])], rest)).toBe(true);
    expect(proposed(context, [complaint('refund', ['a', 1, '100.00'])], rest)).toEqual(['100.00', '50.00']);
    expect(completes(context, [complaint(null, ['a', 1])], rest)).toBe(false);
    // Any other return keeps counting the goods alone.
    expect(completes(context, [complaint('refund', ['a', 1, '100.00'])], rest, false)).toBe(false);
  });
});
