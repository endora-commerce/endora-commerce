import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type { DebitNote } from '../entities/debit-note.entity.js';

/**
 * `debit_note.issued` — issue #2787 (PR 3, Constitution XIII). Issuing the
 * debit note a return's damages are documented by: the note, its lines and its
 * number, written on the Command's transaction with its one audit entry, which
 * names the operator who settled the return.
 *
 * A note follows its order's Organization, so the entry holds names only
 * (`specs/conventions/audit-state.md` §6, `INVOICES_AUDIT_KEYS`): the number,
 * ids and a count — never an amount, a reason the operator gave or anything
 * about the buyer. No domain event follows (ruling Q-6): a note is not an
 * invoice, and nothing downstream of invoices may take it for one.
 */
export const DEBIT_NOTE_ISSUED_ACTION = 'debit_note.issued';
export const DEBIT_NOTE_OBJECT_TYPE = 'debit_note';

export interface IssueDebitNoteCommandInput {
  /** The id the note is created with, so the entry names it before it exists. */
  readonly debitNoteId: string;
  readonly orderId: string;
  readonly returnCaseId: string;
  readonly salesChannelId: string | null;
  readonly lineCount: number;
}

export function makeIssueDebitNoteCommand(
  input: IssueDebitNoteCommandInput,
  write: (em: EntityManager) => Promise<DebitNote>,
): Command<DebitNote> {
  return {
    action: DEBIT_NOTE_ISSUED_ACTION,
    objectType: DEBIT_NOTE_OBJECT_TYPE,
    objectId: input.debitNoteId,
    run: async ({ em }) => {
      const note = await write(em);
      if (note.id !== input.debitNoteId) {
        throw new Error('invoices: the debit note was written under another id than the one its audit entry names.');
      }
      return {
        result: note,
        before: null,
        after: {
          number: note.number,
          orderId: input.orderId,
          returnCaseId: input.returnCaseId,
          salesChannelId: input.salesChannelId,
          lineCount: input.lineCount,
        },
      };
    },
  };
}
