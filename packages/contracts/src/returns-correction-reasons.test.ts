import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  CorrectionIncludedComplaint,
  CorrectionLineFee,
  CorrectiveInvoiceInput,
  CorrectiveInvoiceLine,
} from './returns.js';

/**
 * Issue #2787 — a corrective invoice names why it corrects: the return and the
 * day it was settled, the complaints a line returned in full folds in, and the
 * fee withheld on the return. Every field is optional, so an input built for
 * 0.116.0 is still one, and none of them changes what is credited.
 */
describe('corrective-invoice reasons (#2787)', () => {
  it('adds the return day to the input, optionally', () => {
    expectTypeOf<CorrectiveInvoiceInput['returnedOn']>().toEqualTypeOf<string | undefined>();
  });

  it('adds the folded-in complaints and the fee to a line, optionally', () => {
    expectTypeOf<CorrectiveInvoiceLine['includedComplaints']>().toEqualTypeOf<CorrectionIncludedComplaint[] | undefined>();
    expectTypeOf<CorrectiveInvoiceLine['fee']>().toEqualTypeOf<CorrectionLineFee | undefined>();
    expectTypeOf<CorrectionIncludedComplaint>().toEqualTypeOf<{ caseReference?: string; agreedOn: string }>();
    expectTypeOf<CorrectionLineFee>().toEqualTypeOf<{ amount: number; reason?: string }>();
  });

  it('keeps an input written for 0.116.0 valid', () => {
    const before: CorrectiveInvoiceInput = {
      orderId: 'order-1',
      lines: [{ orderItemId: 'oi-1', productName: 'Widget', quantity: 1, amount: 12.3 }],
      total: 12.3,
      currency: 'PLN',
    };
    const after: CorrectiveInvoiceInput = {
      ...before,
      returnedOn: '2026-12-10',
      caseReference: 'RMA-1',
      lines: [
        {
          ...before.lines[0]!,
          includedComplaints: [{ caseReference: 'RMA-0', agreedOn: '2026-12-01' }],
          fee: { amount: 2.46 },
        },
      ],
    };
    expect(after.lines[0]!.amount).toBe(before.lines[0]!.amount);
  });
});
