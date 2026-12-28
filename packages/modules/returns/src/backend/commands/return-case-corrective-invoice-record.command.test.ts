/**
 * `return_case.corrective_invoice.record` writes names and structure only
 * (#470, D-288): every key of its recorded state is on the case allowlist,
 * including the ids of the return cases that carry a complaint's money (#2787).
 */
import { describe, expect, it } from 'vitest';
import { RETURN_CASE_AUDIT_KEYS } from '../services/return-audit-state.js';
import { makeRecordCorrectiveInvoiceCommand, type RecordCorrectiveInvoiceInput } from './return-case-corrective-invoice-record.command.js';

async function recordedKeys(input: RecordCorrectiveInvoiceInput): Promise<string[]> {
  const row = { id: input.refundId, correctiveInvoiceOutcome: 'awaiting_invoice', correctiveInvoiceId: null as string | null };
  const em = { findOneOrFail: async () => row, flush: async () => undefined };
  const command = makeRecordCorrectiveInvoiceCommand(input);
  const outcome = (await command.run({ em } as never)) as { before: object; after: object };
  return [...Object.keys(outcome.before), ...Object.keys(outcome.after)];
}

describe('return_case.corrective_invoice.record audit state', () => {
  it('records only allowlisted keys for an issued correction that carries other cases', async () => {
    const keys = await recordedKeys({
      returnCaseId: 'case-1',
      refundId: 'refund-1',
      next: { outcome: 'issued', invoiceId: 'invoice-1' },
      trigger: 'invoice_issued',
      includedInReturnCaseIds: ['case-2'],
    });
    expect(keys).toContain('includedInReturnCaseIds');
    expect(keys.filter((key) => !RETURN_CASE_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it('records only allowlisted keys for a failed correction', async () => {
    const keys = await recordedKeys({ returnCaseId: 'case-1', refundId: 'refund-1', next: { outcome: 'failed' }, trigger: 'operator' });
    expect(keys.filter((key) => !RETURN_CASE_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it('records the document that replaced the correction, under allowlisted keys (#3412)', async () => {
    const keys = await recordedKeys({
      returnCaseId: 'case-1',
      refundId: 'refund-1',
      next: { outcome: 'replaced', document: { number: 'KOR/7', date: '2026-12-20' } },
      trigger: 'operator',
    });
    expect(keys).toEqual(expect.arrayContaining(['replacedByNumber', 'replacedByDate']));
    expect(keys.filter((key) => !RETURN_CASE_AUDIT_KEYS.has(key))).toEqual([]);
  });
});
