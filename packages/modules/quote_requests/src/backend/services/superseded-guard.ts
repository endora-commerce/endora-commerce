import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { QuoteRequest } from '../entities/quote-request.entity.js';

/**
 * `specs/219-quote-base-document/` (FR-054, research R-07) — a *Superseded* quote refuses every
 * action that would change it or rely on it: accept, reject, the customer's edit, modify, share,
 * approve, cancel, a change of parties, the PDF send and both baskets. One code, `409
 * RFQ_SUPERSEDED`, and a sentence that names no quote.
 *
 * Each path calls it **after** its visibility check, so a caller who may not see the quote still gets
 * the `404` of an unknown id, and **before** any status or version check, so the reason given is the
 * right one. A path that locks the row asks again under the lock (`lockUnchangedRow`'s
 * `refuseSuperseded`), so a quote superseded between the read and the lock is refused for that, not
 * as a concurrent update.
 *
 * Reading, the PDF download, assignment, custom fields, a derivation and *Submit again* are not
 * refused: they change nothing the closure decided.
 */
export function assertNotSuperseded(quote: Pick<QuoteRequest, 'status'>): void {
  if (quote.status === 'Superseded') throw supersededError();
}

export function supersededError(): HttpError {
  return new HttpError(409, ERROR_CODES.RFQ_SUPERSEDED, 'This quote was replaced by a newer one.');
}
