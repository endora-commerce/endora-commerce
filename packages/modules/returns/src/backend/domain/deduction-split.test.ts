import { describe, expect, it } from 'vitest';
import { returnLineCredit, withheldAmount, withheldOnReturnLines, type WithheldReplayInput } from './deduction-split.js';
import type { RefundOrder } from './refund-math.js';

/**
 * Issue #2787 — what a return line credits on a corrective invoice, and what
 * the operator withheld on it. Until the deduction kind ships (PR 3), every
 * withheld amount is a fee (issue #854): it stays in the goods' value, with
 * VAT, and the line names it. The figure is what the operator withheld — the
 * line's effective default less what was approved — never the cut the line
 * ceiling made for complaint money, which is a price reduction.
 */
describe('returnLineCredit (#2787)', () => {
  it('credits what was approved, and names a fee that stays in the goods', () => {
    expect(returnLineCredit({ approved: '90.00', deduction: { kind: 'fee', amount: '10.00' } })).toEqual({
      creditAmount: '90.00',
      fee: '10.00',
    });
  });

  it('adds the complaint money a line returned in full folds in (Q-B)', () => {
    expect(returnLineCredit({ approved: '90.00', deduction: { kind: 'fee', amount: '10.00' }, complaintMoney: '23.00' })).toEqual({
      creditAmount: '113.00',
      fee: '10.00',
    });
  });

  it('names no fee when nothing was withheld', () => {
    expect(returnLineCredit({ approved: '100.00', deduction: { kind: 'fee', amount: '0.00' } })).toEqual({ creditAmount: '100.00' });
    expect(returnLineCredit({ approved: '100.00' })).toEqual({ creditAmount: '100.00' });
  });
});

describe('withheldAmount (#2787)', () => {
  it('is the effective default less what was approved, at two places, never below 0', () => {
    expect(withheldAmount('22.04', '15')).toBe('7.04');
    expect(withheldAmount('10.01', '10.01')).toBe('0.00');
    expect(withheldAmount('10.00', '10.004')).toBe('0.00');
  });
});

/**
 * A return settled before the order's first VAT invoice is corrected after
 * it, so its withheld amount is replayed from what the settlement stored: the
 * stored default, bounded by the line ceiling as it stood when the case was
 * settled — the order's line value less the defaults of returns and the money
 * of complaints settled before it.
 */
describe('withheldOnReturnLines — the replay (#2787)', () => {
  /** One line, 1 × 100.00 net at 23 %: 123.00 paid. */
  const order: RefundOrder = {
    vatMethod: 'per_rate',
    productsPaidTotal: '123.00',
    discountTotal: '0.00',
    orderLines: [{ orderItemId: 'X', unitNetPrice: '100.00', taxRate: '0.2300', purchasedQty: 1, paidLineAmount: '123.00', returnable: true }],
  };
  const at = (day: number) => new Date(Date.UTC(2026, 11, day, 10));
  const replay = (over: Partial<WithheldReplayInput>) =>
    withheldOnReturnLines({
      order,
      caseId: 'ret',
      cases: [{ id: 'ret', kind: 'return', resolutionType: 'refund', statusCode: 'resolved', resolvedAt: at(10) }],
      items: [
        {
          id: 'ret-1',
          returnCaseId: 'ret',
          orderItemId: 'X',
          quantity: 1,
          defaultRefundAmount: '123.00',
          defaultDiscountAmount: '0.00',
          approvedRefundAmount: '100.00',
        },
      ],
      ...over,
    });

  it('is the stored default less what was approved without a complaint', () => {
    expect(replay({})).toEqual(new Map([['ret-1', '23.00']]));
  });

  it('leaves out the ceiling cut a complaint settled before it made', () => {
    const withComplaint = replay({
      cases: [
        { id: 'cmp', kind: 'complaint', resolutionType: 'refund', statusCode: 'resolved', resolvedAt: at(5) },
        { id: 'ret', kind: 'return', resolutionType: 'refund', statusCode: 'resolved', resolvedAt: at(10) },
      ],
      items: [
        {
          id: 'cmp-1',
          returnCaseId: 'cmp',
          orderItemId: 'X',
          quantity: 1,
          defaultRefundAmount: '123.00',
          defaultDiscountAmount: '0.00',
          approvedRefundAmount: '23.00',
        },
        {
          id: 'ret-1',
          returnCaseId: 'ret',
          orderItemId: 'X',
          quantity: 1,
          defaultRefundAmount: '123.00',
          defaultDiscountAmount: '0.00',
          approvedRefundAmount: '90.00',
        },
      ],
    });
    // Effective 123.00 − 23.00 = 100.00; 90.00 approved withholds 10.00.
    expect(withComplaint).toEqual(new Map([['ret-1', '10.00']]));
  });

  it('ignores a complaint settled after the return', () => {
    const later = replay({
      cases: [
        { id: 'ret', kind: 'return', resolutionType: 'refund', statusCode: 'resolved', resolvedAt: at(10) },
        { id: 'cmp', kind: 'complaint', resolutionType: 'refund', statusCode: 'resolved', resolvedAt: at(12) },
      ],
      items: [
        {
          id: 'ret-1',
          returnCaseId: 'ret',
          orderItemId: 'X',
          quantity: 1,
          defaultRefundAmount: '123.00',
          defaultDiscountAmount: '0.00',
          approvedRefundAmount: '90.00',
        },
        {
          id: 'cmp-1',
          returnCaseId: 'cmp',
          orderItemId: 'X',
          quantity: 1,
          defaultRefundAmount: '123.00',
          defaultDiscountAmount: '0.00',
          approvedRefundAmount: '23.00',
        },
      ],
    });
    expect(later).toEqual(new Map([['ret-1', '33.00']]));
  });

  it('is 0.00 for the default approved, and for a line cut only by the ceiling', () => {
    expect(
      replay({
        cases: [
          { id: 'cmp', kind: 'complaint', resolutionType: 'refund', statusCode: 'resolved', resolvedAt: at(5) },
          { id: 'ret', kind: 'return', resolutionType: 'refund', statusCode: 'resolved', resolvedAt: at(10) },
        ],
        items: [
          {
            id: 'cmp-1',
            returnCaseId: 'cmp',
            orderItemId: 'X',
            quantity: 1,
            defaultRefundAmount: '123.00',
            defaultDiscountAmount: '0.00',
            approvedRefundAmount: '23.00',
          },
          {
            id: 'ret-1',
            returnCaseId: 'ret',
            orderItemId: 'X',
            quantity: 1,
            defaultRefundAmount: '123.00',
            defaultDiscountAmount: '0.00',
            approvedRefundAmount: '100.00',
          },
        ],
      }),
    ).toEqual(new Map([['ret-1', '0.00']]));
  });
});
