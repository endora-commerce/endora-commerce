import { describe, expect, expectTypeOf, it } from 'vitest';
import { ERROR_CODES } from './errors.js';
import {
  adminDebitNoteListResponseSchema,
  adminDebitNotesListQuerySchema,
  debitNoteLineSchema,
  debitNoteSchema,
  type DebitNoteInput,
  type DebitNotePort,
  type DebitNoteResult,
} from './debit-notes.js';
import * as contracts from './index.js';

/**
 * Issue #2787 (PR 3) — damages withheld on a return are documented by a debit
 * note ("nota księgowa") that `invoices` issues: not a VAT document, so not an
 * `InvoiceKind`, and a port of its own.
 */
describe('the debit note (#2787)', () => {
  it('is issued and validated through a port of three required methods', () => {
    expectTypeOf<DebitNotePort['validateForReturn']>().toEqualTypeOf<(input: DebitNoteInput) => Promise<void>>();
    // #2903 — a settlement withholding no damages asks whether the case has a note.
    expectTypeOf<DebitNotePort['validateNoNoteForReturn']>().toEqualTypeOf<(returnCaseId: string) => Promise<void>>();
    expectTypeOf<DebitNotePort['emailForReturn']>().toEqualTypeOf<(input: { returnCaseId: string; buyerReadsReturn: boolean }) => Promise<void>>();
    expectTypeOf<DebitNotePort['issueForReturn']>().toEqualTypeOf<(input: DebitNoteInput) => Promise<DebitNoteResult>>();
    expectTypeOf<DebitNoteResult>().toEqualTypeOf<{ id: string; number: string }>();
  });

  it('takes the return case as its key, and one line per order line', () => {
    expectTypeOf<DebitNoteInput['returnCaseId']>().toEqualTypeOf<string>();
    expectTypeOf<DebitNoteInput['rmaNumber']>().toEqualTypeOf<string | null>();
    expectTypeOf<DebitNoteInput['settledOn']>().toEqualTypeOf<string>();
    expectTypeOf<DebitNoteInput['deliveryRefused']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<DebitNoteInput['lines'][number]>().toEqualTypeOf<{
      readonly orderItemId: string;
      readonly productName: string;
      readonly amount: string;
      readonly reason: string;
    }>();
  });

  it('reads back with its lines and no VAT', () => {
    const line = { ordinal: 1, orderItemId: null, name: 'Damages', amount: 20 };
    expect(debitNoteLineSchema.safeParse(line).success).toBe(true);
    expect(debitNoteLineSchema.safeParse({ ...line, amount: 0 }).success).toBe(false);
    expect(Object.keys(debitNoteSchema.shape)).not.toContain('taxTotal');
    expect(Object.keys(debitNoteSchema.shape)).not.toContain('vatSummary');
  });

  it('lists by order and by return case, a page at a time', () => {
    const orderId = '00000000-0000-4000-8000-000000000001';
    expect(adminDebitNotesListQuerySchema.parse({ 'filter[orderId]': orderId, limit: '10' })).toEqual({
      'filter[orderId]': orderId,
      limit: 10,
    });
    expect(adminDebitNotesListQuerySchema.safeParse({ 'filter[orderId]': 'nope' }).success).toBe(false);
    expect(adminDebitNoteListResponseSchema.safeParse({ data: [], pagination: { cursor: null, hasMore: false, limit: 50 } }).success).toBe(
      true,
    );
  });

  it('refuses a note with nothing to charge under its own code', () => {
    expect(ERROR_CODES.DEBIT_NOTE_EMPTY).toBe('DEBIT_NOTE_EMPTY');
  });

  it('refuses a note asked again for other amounts under its own code (#2903)', () => {
    expect(ERROR_CODES.DEBIT_NOTE_AMOUNT_CHANGED).toBe('DEBIT_NOTE_AMOUNT_CHANGED');
  });

  it('is exported from the package root, and publishes no event of its own (Q-6)', () => {
    expect(contracts.debitNoteSchema).toBe(debitNoteSchema);
    expect(Object.keys(contracts).some((key) => /DebitNoteIssued/i.test(key))).toBe(false);
  });
});
