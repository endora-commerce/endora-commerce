import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { QuoteRequest } from '../entities/quote-request.entity.js';
import { supersededError } from './superseded-guard.js';

/**
 * Take one Quote Request's row inside the caller's transaction, having checked
 * that the row is still the one the caller read.
 *
 * Every transition of a request reads it, validates it and writes it, and
 * between the read and the write the request can change under the caller: the
 * expiry sweep can expire it, or the other party can answer it. Nothing guarded
 * that window. A buyer's accept that raced the sweep answered 200 and left a
 * request `Approved` with `expiredAt` set, an `expired` row in its history, an
 * `rfq.expired.v1` announced for an approved quote and one `version` bump
 * lost.
 *
 * This is the guard, the same on every side. Each transition is a Command, and
 * calls it in the transaction the Command Bus opened for it (issue #1824),
 * before it writes anything:
 *
 *  1. take the row `for update` on the Command's `em`;
 *  2. compare the row's `version` with the one the caller read — every
 *     transition and the sweep bump it — and refuse with `VERSION_CONFLICT`
 *     when it moved: what the caller validated is no longer what is stored.
 *
 * The Command then makes its change on the same `em`, and the Command Bus
 * commits it, or rolls it back with the lock released.
 *
 * The expiry sweep takes the same row `for update skip locked`, so the two are
 * mutually exclusive in both orders: a transition that holds the row is skipped
 * by the sweep, which finds it answered on its next pass; a sweep that got
 * there first has bumped the version, and the transition is refused.
 *
 * **Everything the change writes is written on the Command's `em`.** The
 * history entry a transition announces, the revision it records and the
 * notification records that name that entry are part of the change
 * (`specs/179-rfq-and-customer-notifications/` FR-001, research R-6): they
 * commit with it or not at all. Each is written by passing `em` as `within`
 * (`RfqEventService.append`, `RfqRevisionService.record`,
 * `RfqNotificationService.record`). A row written on a connection of its own
 * instead would reference this row, and wait on its lock forever.
 *
 * What may not be inside is what cannot be taken back: an event announced on
 * the bus, and the delivery kick. The event is the Command's `event`,
 * dispatched once on commit; the kick is the caller's, after `CommandBus.run`
 * returned.
 *
 * (The customer's own draft edit, the Command `quote_request.patch_draft`,
 * notifies nobody, and `RfqService.patchDraft` still appends its revision and
 * history entry after the Command commits.)
 */
export async function lockUnchangedRow(
  em: EntityManager,
  rfq: Pick<QuoteRequest, 'id' | 'version'>,
  options: {
    /**
     * `specs/219-quote-base-document/` (FR-054, research R-07) — a path that a *Superseded* quote
     * refuses asks the locked row's status before its version: a quote superseded between the
     * caller's read and this lock answers `RFQ_SUPERSEDED`, the reason, not `VERSION_CONFLICT`.
     */
    refuseSuperseded?: boolean;
  } = {},
): Promise<void> {
  const row = await readRowUnderLock(em, rfq.id, 'update');
  if (options.refuseSuperseded && row?.status === 'Superseded') throw supersededError();
  if (!row || row.version !== rfq.version) {
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
  }
}

/**
 * `specs/219-quote-base-document/` — the one read of a quote's status and version under a row lock,
 * on the caller's transaction: `update` for a transition ({@link lockUnchangedRow}), `share` for a
 * path that only relies on the status, such as the basket seed, so a share closing the quote (which
 * holds the row `for update`) and that path take turns. `undefined` for a row that is gone.
 *
 * Never hold it across a call to something outside the database: the lock lasts until the
 * transaction ends (the PDF send reads its status without one for that reason).
 */
export async function readRowUnderLock(
  em: EntityManager,
  quoteRequestId: string,
  mode: 'update' | 'share',
): Promise<{ readonly version: number; readonly status: QuoteRequest['status'] } | undefined> {
  const [row] = await em.execute<Array<{ version: number | string; status: QuoteRequest['status'] }>>(
    `select "version", "status" from "quote_requests" where "id" = ? for ${mode === 'update' ? 'update' : 'share'}`,
    [quoteRequestId],
  );
  return row ? { version: Number(row.version), status: row.status } : undefined;
}
