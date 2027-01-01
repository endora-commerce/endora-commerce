import { describe, expect, it } from 'vitest';
import type { SettlementRequest } from '@endora-commerce/contracts';
import {
  hasUnfinishedSettlement,
  isSameSettlement,
  readSettlementDecision,
  settlementAlreadyDecided,
  settlementUnfinished,
  withinACent,
  withoutDeductionReasons,
  type SettlementDecision,
} from './settlement-decision.js';

const decision: SettlementDecision = {
  version: 1,
  resolutionType: 'refund',
  refundPaymentMethodId: 'method-1',
  createCorrection: true,
  lowersDebt: false,
  lowersAmountDue: false,
  decidedAt: '2026-12-26T08:00:00.000Z',
  timeZone: 'Europe/Warsaw',
  lines: [
    {
      returnCaseItemId: 'a',
      requested: '50.00',
      approved: '50.00',
      defaultRefund: '100.00',
      defaultDiscount: '0.00',
      deduction: { kind: 'damages', amount: '50.00', reason: 'Scratched' },
    },
    // Asked for the default of 20.00, settled at the lower one recomputed.
    { returnCaseItemId: 'b', requested: '20.00', approved: '18.00', defaultRefund: '18.00', defaultDiscount: '0.00', deduction: null },
  ],
  delivery: { default: '10.00', approved: '10.00', stated: false },
  surcharge: { default: '0.00', approved: '0.00', stated: false },
  total: '78.00',
  audit: { recomputedDefaultItemIds: ['b'], ceilingBoundItemIds: [], earlierAttempt: false, resolutionStatedByOperator: false, nothingEarlierStatedFor: [] },
};
const rc = { id: 'case-1', rmaNumber: 'RMA-7', settlementDecision: decision as unknown, settlementDecidedAt: new Date() };

const request = (over: Partial<SettlementRequest> = {}): SettlementRequest =>
  ({
    resolutionType: 'refund',
    refundPaymentMethodId: 'method-1',
    lines: [
      { returnCaseItemId: 'a', approvedRefundAmount: 50, deductionKind: 'damages', deductionReason: 'Scratched' },
      { returnCaseItemId: 'b', approvedRefundAmount: 20 },
    ],
    ...over,
  }) as SettlementRequest;
const same = (over: Partial<SettlementRequest> = {}, createCorrection = true) =>
  isSameSettlement(decision, request(over), { createCorrection, storedAmountOf: (id) => (id === 'b' ? '20.00' : undefined) });

describe('the stored decision of a settlement (#2903)', () => {
  it('reads what was stored, and nothing when nothing was', () => {
    expect(readSettlementDecision(rc)).toEqual(decision);
    expect(readSettlementDecision({ id: 'case-1' })).toBeNull();
    expect(hasUnfinishedSettlement({ id: 'case-1' })).toBe(false);
  });

  it.each([
    ['another version', { ...decision, version: 2 }],
    ['a key it does not know', { ...decision, extra: true }],
    ['an amount that is no two-place decimal', { ...decision, total: 78 }],
    ['nothing, though the moment is stamped', null],
  ])('refuses %s, naming the return', (_label, settlementDecision) => {
    expect(() => readSettlementDecision({ ...rc, settlementDecision })).toThrow(
      expect.objectContaining({
        statusCode: 409,
        code: 'RETURN_SETTLEMENT_DECISION_UNREADABLE',
        details: { reference: 'RMA-7', returnCaseId: 'case-1' },
      }),
    );
    expect(hasUnfinishedSettlement({ ...rc, settlementDecision })).toBe(true);
  });

  it('names the return an unfinished settlement blocks', () => {
    expect(settlementUnfinished(rc)).toMatchObject({ code: 'RETURN_SETTLEMENT_UNFINISHED', details: { reference: 'RMA-7' } });
  });

  it('takes the same choices as the same settlement: the first request again, or the stored amounts sent back', () => {
    expect(same()).toBe(true);
    // The case page sends the stored amounts back.
    expect(
      same({
        lines: [
          { returnCaseItemId: 'a', approvedRefundAmount: 50, deductionKind: 'damages' },
          { returnCaseItemId: 'b', approvedRefundAmount: 18 },
        ] as SettlementRequest['lines'],
        deliveryRefundAmount: 10,
        surchargeRefundAmount: 0,
      }),
    ).toBe(true);
    // A line left out asks for its stored amount, and another reason is no other settlement.
    expect(
      same({
        lines: [{ returnCaseItemId: 'a', approvedRefundAmount: 50, deductionKind: 'damages', deductionReason: 'Other words' }] as SettlementRequest['lines'],
      }),
    ).toBe(true);
  });

  it.each<[string, Partial<SettlementRequest>, boolean?]>([
    ['store credit', { resolutionType: 'credit', refundPaymentMethodId: undefined }],
    ['a replacement', { resolutionType: 'replacement', refundPaymentMethodId: undefined }],
    ['another payment method', { refundPaymentMethodId: 'method-2' }],
    ['no correction', {}, false],
    ['another delivery amount', { deliveryRefundAmount: 5 }],
    ['a surcharge', { surchargeRefundAmount: 1 }],
    [
      'another amount',
      {
        lines: [
          { returnCaseItemId: 'a', approvedRefundAmount: 70, deductionKind: 'damages' },
          { returnCaseItemId: 'b', approvedRefundAmount: 20 },
        ] as SettlementRequest['lines'],
      },
    ],
    [
      'the damages as a fee',
      {
        lines: [
          { returnCaseItemId: 'a', approvedRefundAmount: 50 },
          { returnCaseItemId: 'b', approvedRefundAmount: 20 },
        ] as SettlementRequest['lines'],
      },
    ],
    [
      'a line the case does not have',
      { lines: [...request().lines, { returnCaseItemId: 'c', approvedRefundAmount: 0 }] as SettlementRequest['lines'] },
    ],
  ])('takes %s as another settlement', (_label, over, createCorrection = true) => {
    expect(same(over, createCorrection)).toBe(false);
  });

  it('shows the decision in the refusal, without the reason', () => {
    const refusal = settlementAlreadyDecided('PLN', decision);
    expect(refusal).toMatchObject({
      statusCode: 409,
      code: 'RETURN_SETTLEMENT_DECIDED',
      details: { code: 'refund', total: '78.00', currency: 'PLN', refundPaymentMethodId: 'method-1' },
    });
    expect(JSON.stringify(refusal.details)).not.toContain('Scratched');
  });

  it('erases the reasons and nothing else, also in a decision it cannot read', () => {
    const erased = withoutDeductionReasons(decision) as SettlementDecision;
    expect(erased.lines[0]!.deduction).toEqual({ kind: 'damages', amount: '50.00', reason: null });
    expect(readSettlementDecision({ ...rc, settlementDecision: erased })).toEqual(erased);
    expect(withoutDeductionReasons({ version: 9, things: [{ reason: 'Scratched', x: 1 }] })).toEqual({
      version: 9,
      things: [{ reason: null, x: 1 }],
    });
  });

  it('takes amounts a cent apart as the same', () => {
    expect([withinACent('10.00', '10.01'), withinACent('10.01', '10.00'), withinACent('10.00', '10.02')]).toEqual([true, true, false]);
  });
});
