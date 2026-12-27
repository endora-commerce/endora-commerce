import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  returnCaseOrderLockKey,
  type DebitNoteInput,
  type DebitNotePort,
  type ReturnCaseDetail,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { makeRecordDebitNoteCommand } from '../commands/return-case-debit-note-record.command.js';
import { isoDay } from './correction-input.js';
import type { DebitNoteEmail } from './debit-note-email.js';

/** How long the operator's action waits for a settlement of the same order. */
const LOCK_TIMEOUT = '15s';
/** PostgreSQL's `lock_not_available`, raised when `lock_timeout` elapses. */
const LOCK_NOT_AVAILABLE = '55P03';

export interface ReturnDebitNoteServiceDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  /** `invoices`' debit notes, resolved per call (`degrades-without` in the manifest). */
  debitNote: DebitNotePort;
  /** Issue #3284 — mails the note to the buyer, once it is on the case. Absent: no mail. */
  emailDebitNote?: DebitNoteEmail;
  /** Whether `invoices` is present: off, the note cannot be issued, and nothing asks. */
  available: () => boolean;
  /** `returns.time_zone` for a sales channel: the settlement's day is a calendar day in it. */
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
}

/** The debit note as a case's detail reads it. */
export type ReturnCaseDebitNote = NonNullable<ReturnCaseDetail['debitNote']>;

/**
 * The input of a case's debit note, from what its settlement decided — one
 * line per line it withheld damages on — or `null` when it withheld none.
 * One builder for the settlement and for the operator's retry, so the note
 * issued later is the note the settlement would have issued.
 */
export function debitNoteInputOf(
  rc: Pick<ReturnCase, 'id' | 'orderId' | 'currency' | 'rmaNumber' | 'deliveryRefused'>,
  lines: ReadonlyArray<{ orderItemId: string; productName: string; kind: string; amount: string; reason: string }>,
  settledOn: string,
): DebitNoteInput | null {
  const damages = lines.filter((l) => l.kind === 'damages');
  if (damages.length === 0 || rc.orderId == null) return null;
  return {
    returnCaseId: rc.id,
    orderId: rc.orderId,
    currency: rc.currency,
    rmaNumber: rc.rmaNumber ?? null,
    settledOn,
    ...(rc.deliveryRefused === true ? { deliveryRefused: true as const } : {}),
    lines: damages.map((l) => ({ orderItemId: l.orderItemId, productName: l.productName, amount: l.amount, reason: l.reason })),
  };
}

/**
 * Issue #2787 (PR 3) — the operator's *Issue debit note* on a case whose note
 * failed at settlement, or was not issued because `invoices` was off. Under
 * the order's returns lock, as a settlement holds it, and from what the
 * settlement stored of each line's damages. `invoices` keys the note by the
 * case, so a note issued by an attempt that failed afterwards is answered,
 * never issued twice — and refused with `DEBIT_NOTE_AMOUNT_CHANGED` when its
 * amounts are not the stored damages (issue #2903). A refusal is answered as
 * it is, and the case keeps its outcome; an issued note is recorded through
 * `return_case.debit_note.record`.
 */
export class ReturnDebitNoteService {
  constructor(private readonly deps: ReturnDebitNoteServiceDeps) {}

  async issueForCase(caseId: string): Promise<ReturnCaseDebitNote> {
    if (!isUuidShape(caseId)) throw notFound();
    const em = this.deps.emFactory();
    const rc = await em.findOne(ReturnCase, { id: caseId });
    if (!rc) throw notFound();
    if (rc.orderId == null || !isWaiting(rc)) throw notPending();
    if (!this.deps.available()) throw new ModuleDisabledError('invoices');
    const orderId = rc.orderId;
    const connection = em.getConnection();
    return connection.transactional(async (lock) => {
      await connection.execute(`select set_config('lock_timeout', ?, true)`, [LOCK_TIMEOUT], 'all', lock);
      try {
        await connection.execute('select pg_advisory_xact_lock(hashtext(?))', [returnCaseOrderLockKey(orderId)], 'all', lock);
      } catch (err) {
        if ((err as { code?: string }).code !== LOCK_NOT_AVAILABLE) throw err;
        throw new HttpError(
          409,
          ERROR_CODES.RETURN_SETTLEMENT_IN_PROGRESS,
          'Another return of this order is being settled. Try again in a moment.',
          { orderId },
        );
      }
      // Read again under the lock: another retry that held it may have issued it.
      const fresh = this.deps.emFactory();
      const current = await fresh.findOne(ReturnCase, { id: caseId });
      if (!current || !isWaiting(current)) throw notPending();
      const items = await fresh.find(ReturnCaseItem, { returnCaseId: caseId }, { orderBy: { id: 'asc' } });
      const timeZone = await this.deps.resolveTimeZone(current.salesChannelId);
      const input = debitNoteInputOf(
        current,
        items
          .filter((it) => it.orderItemId != null && it.deductionKind != null)
          .map((it) => ({
            orderItemId: it.orderItemId!,
            productName: it.productName,
            kind: it.deductionKind!,
            amount: it.deductionAmount ?? '0.00',
            // Erased with the customer's data: `invoices` states a generic wording.
            reason: it.deductionReason ?? '',
          })),
        isoDay(current.resolvedAt ?? new Date(), timeZone),
      );
      if (!input) throw notPending();
      const note = await this.deps.debitNote.issueForReturn(input);
      await this.deps.commandBus.run<void>(makeRecordDebitNoteCommand({ returnCaseId: caseId, debitNoteId: note.id, number: note.number }));
      this.deps.emailDebitNote?.(current);
      return { outcome: 'issued', id: note.id, number: note.number };
    });
  }
}

/** A note the settlement could not issue: failed, or `invoices` was off. */
function isWaiting(rc: ReturnCase): boolean {
  return rc.debitNoteOutcome === 'failed' || rc.debitNoteOutcome === 'unavailable';
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
}

function notPending(): HttpError {
  return new HttpError(409, ERROR_CODES.INVALID_TRANSITION, 'This case has no debit note waiting to be issued.', {
    code: 'debit_note_not_pending',
  });
}
