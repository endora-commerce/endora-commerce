import { compareDecimals, type CorrectionWording } from '@endora-commerce/contracts';
import type { Invoice } from '../entities/invoice.entity.js';

/** The wording every correction is issued with from issue #3282 on. */
export const NEW_CORRECTION_WORDING: CorrectionWording = 'reduction';

/**
 * By how much a correction lowers the amount, gross and positive, or `null`
 * for any other document (issue #3282).
 *
 * Every correction the platform issues credits, and stores what it credits as a
 * positive total. An imported one keeps its source system's sign: negative
 * lowers the amount, positive is read as raising it.
 */
export function reductionAmountOf(invoice: Pick<Invoice, 'kind' | 'origin' | 'total'>): string | null {
  if (invoice.kind !== 'correction') return null;
  if (invoice.origin !== 'erp_import') return invoice.total;
  return compareDecimals(invoice.total, 0) < 0 ? invoice.total.replace(/^-/, '') : null;
}

/**
 * The wording a correction's PDF is printed in, `null` for the one from before
 * issue #3282 — the only place that decides it. A correction issued earlier has
 * no wording stored and keeps its print. Should those take the new wording too,
 * answer `NEW_CORRECTION_WORDING` for them here.
 */
export function correctionWordingOf(
  invoice: Pick<Invoice, 'kind' | 'correctionWording'>,
): CorrectionWording | null {
  return invoice.kind === 'correction' ? (invoice.correctionWording ?? null) : null;
}
