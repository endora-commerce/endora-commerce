import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  deductionKindSchema,
  returnCaseDetailSchema,
  returnCaseItemSchema,
  settlementPrefillSchema,
  settlementRequestSchema,
  type DeductionKind,
  type OrderReturnRefund,
  type ReturnCaseDetail,
  type ReturnCaseItemDto,
  type SettlementPrefill,
  type SettlementRequest,
} from './returns.js';

/**
 * Issue #2787 (PR 3) — an amount withheld on a return line is either a fee,
 * which stays in the sale with its VAT, or damages, which a debit note
 * documents outside VAT. Every addition is optional, so a client written for
 * 0.117.0 keeps working: a line sent without a kind is a fee.
 */
describe('the deduction kind (#2787)', () => {
  it('is a closed set of two codes', () => {
    expectTypeOf<DeductionKind>().toEqualTypeOf<'fee' | 'damages'>();
    expect(deductionKindSchema.options).toEqual(['fee', 'damages']);
    expect(deductionKindSchema.safeParse('penalty').success).toBe(false);
  });

  it('takes an optional kind and reason on a settlement line', () => {
    type Line = SettlementRequest['lines'][number];
    expectTypeOf<Line['deductionKind']>().toEqualTypeOf<DeductionKind | undefined>();
    expectTypeOf<Line['deductionReason']>().toEqualTypeOf<string | undefined>();
    const id = '00000000-0000-4000-8000-000000000001';
    const parsed = settlementRequestSchema.parse({
      resolutionType: 'refund',
      lines: [{ returnCaseItemId: id, approvedRefundAmount: 80, deductionKind: 'damages', deductionReason: '  scratched case  ' }],
    });
    expect(parsed.lines[0]).toEqual({
      returnCaseItemId: id,
      approvedRefundAmount: 80,
      deductionKind: 'damages',
      deductionReason: 'scratched case',
    });
    // A 0.117.0 client: no kind, no reason.
    expect(settlementRequestSchema.parse({ resolutionType: 'refund', lines: [{ returnCaseItemId: id, approvedRefundAmount: 80 }] }).lines[0]).toEqual({
      returnCaseItemId: id,
      approvedRefundAmount: 80,
    });
  });

  it('refuses an empty reason, one over 200 characters, and an unknown kind', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const line = (extra: object) =>
      settlementRequestSchema.safeParse({ resolutionType: 'refund', lines: [{ returnCaseItemId: id, approvedRefundAmount: 1, ...extra }] }).success;
    expect(line({ deductionReason: '   ' })).toBe(false);
    expect(line({ deductionReason: 'x'.repeat(201) })).toBe(false);
    expect(line({ deductionReason: 'x'.repeat(200) })).toBe(true);
    expect(line({ deductionKind: 'tax' })).toBe(false);
  });

  it('offers the allowed kinds per line, and says whether a debit note can be issued', () => {
    type PrefillItem = SettlementPrefill['items'][number];
    expectTypeOf<PrefillItem['allowedDeductionKinds']>().toEqualTypeOf<DeductionKind[] | undefined>();
    expectTypeOf<SettlementPrefill['debitNoteAvailable']>().toEqualTypeOf<boolean | undefined>();
    expect(settlementPrefillSchema.shape.debitNoteAvailable.safeParse(undefined).success).toBe(true);
  });

  it("shows each line's deduction and the case's debit note on the detail, optionally", () => {
    expectTypeOf<ReturnCaseItemDto['deduction']>().toEqualTypeOf<
      { kind: DeductionKind; amount: number; reason: string | null } | undefined
    >();
    expectTypeOf<ReturnCaseDetail['debitNote']>().toEqualTypeOf<
      { outcome: 'issued' | 'failed' | 'unavailable'; id: string | null; number: string | null } | undefined
    >();
    expect(returnCaseItemSchema.shape.deduction.safeParse(undefined).success).toBe(true);
    expect(returnCaseItemSchema.shape.deduction.safeParse({ kind: 'damages', amount: 20, reason: 'dent' }).success).toBe(true);
    expect(returnCaseDetailSchema.shape.debitNote.safeParse(undefined).success).toBe(true);
    expect(
      returnCaseDetailSchema.shape.debitNote.safeParse({ outcome: 'pending', id: null, number: null }).success,
    ).toBe(false);
  });

  it('tells the invoice the damages a refund withheld, optionally (Q-2)', () => {
    expectTypeOf<OrderReturnRefund['damages']>().toEqualTypeOf<string | undefined>();
  });
});
