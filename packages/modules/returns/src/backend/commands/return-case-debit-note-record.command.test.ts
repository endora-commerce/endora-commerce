/**
 * Issue #2787 (PR 3) — `return_case.debit_note.record` moves a case's debit
 * note from `failed` or `unavailable` to `issued`. Names and structure only
 * (#470, D-288): every key of its recorded state is on the case allowlist,
 * and the note's number, which names an amount's document, is not recorded.
 */
import { describe, expect, it } from 'vitest';
import { RETURN_CASE_AUDIT_KEYS } from '../services/return-audit-state.js';
import { makeRecordDebitNoteCommand, RETURN_CASE_DEBIT_NOTE_RECORD_ACTION } from './return-case-debit-note-record.command.js';

const CASE_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const NOTE_ID = 'aaaaaaaa-0000-4000-8000-0000000000d1';

describe('return_case.debit_note.record (#2787, PR 3)', () => {
  it('stores the note on the case and records its outcome and id, allowlisted keys only', async () => {
    const row = { id: CASE_ID, debitNoteOutcome: 'failed', debitNoteId: null as string | null, debitNoteNumber: null as string | null };
    const em = { findOneOrFail: async () => row, flush: async () => undefined };
    const command = makeRecordDebitNoteCommand({ returnCaseId: CASE_ID, debitNoteId: NOTE_ID, number: 'NK 1/2026' });
    expect(command).toMatchObject({ action: RETURN_CASE_DEBIT_NOTE_RECORD_ACTION, objectType: 'return_case', objectId: CASE_ID });
    expect(RETURN_CASE_DEBIT_NOTE_RECORD_ACTION).toBe('return_case.debit_note.record');
    const outcome = (await command.run({ em } as never)) as { before: object; after: object };
    expect(row).toEqual({ id: CASE_ID, debitNoteOutcome: 'issued', debitNoteId: NOTE_ID, debitNoteNumber: 'NK 1/2026' });
    expect(outcome.before).toEqual({ debitNote: 'failed' });
    expect(outcome.after).toEqual({ debitNote: 'issued', debitNoteId: NOTE_ID });
    const keys = [...Object.keys(outcome.before), ...Object.keys(outcome.after)];
    expect(keys.filter((key) => !RETURN_CASE_AUDIT_KEYS.has(key))).toEqual([]);
  });
});
