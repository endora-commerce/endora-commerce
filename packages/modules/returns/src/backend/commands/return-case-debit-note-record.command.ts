import type { Command } from '@endora-commerce/platform/commands';
import { ReturnCase } from '../entities/return-case.entity.js';

/** The Command that records a debit note issued after the settlement (issue #2787, PR 3). */
export const RETURN_CASE_DEBIT_NOTE_RECORD_ACTION = 'return_case.debit_note.record';

export interface RecordDebitNoteInput {
  readonly returnCaseId: string;
  readonly debitNoteId: string;
  /** The note's number: stored on the case, which names it while `invoices` is off; never audited. */
  readonly number: string;
}

/**
 * `return_case.debit_note.record` — a case's debit note, issued by an
 * operator once it had failed at settlement or `invoices` was off. Records the
 * outcome it moved from and to, and the note by id: names and structure only
 * (#470).
 */
export function makeRecordDebitNoteCommand(input: RecordDebitNoteInput): Command<void> {
  return {
    action: RETURN_CASE_DEBIT_NOTE_RECORD_ACTION,
    objectType: 'return_case',
    objectId: input.returnCaseId,
    run: async ({ em }) => {
      const row = await em.findOneOrFail(ReturnCase, { id: input.returnCaseId });
      const before = { debitNote: row.debitNoteOutcome ?? null };
      row.debitNoteOutcome = 'issued';
      row.debitNoteId = input.debitNoteId;
      row.debitNoteNumber = input.number;
      await em.flush();
      return { result: undefined, before, after: { debitNote: 'issued', debitNoteId: input.debitNoteId } };
    },
  };
}
