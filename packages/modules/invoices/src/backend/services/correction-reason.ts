import {
  CORRECTION_REASON_MAX_LENGTH,
  type CorrectionCause,
  type CorrectiveInvoiceInput,
} from '@endora-commerce/contracts';

/**
 * Issue #2820 — what a line template is filled with in place of the product
 * when the line's reason is wanted rather than its name. A placeholder left as
 * it is: whatever fills the template, it comes back unchanged and is cut off.
 */
export const PRODUCT_SLOT = '{product}';

const SEPARATOR = '; ';
const ELLIPSIS = '…';

/**
 * A line's reason: its name, filled with {@link PRODUCT_SLOT} for the
 * product, without the product. Every shipped template ends with
 * `: {product}`; a translation that puts the product elsewhere loses only the
 * product.
 */
export function reasonWithoutProduct(filled: string): string {
  const atEnd = filled.replace(/\s*[:–—-]?\s*\{product\}\s*$/u, '');
  if (!atEnd.includes(PRODUCT_SLOT)) return atEnd.trim();
  return atEnd.replace(/\s*\{product\}/gu, '').trim();
}

/**
 * The document-level reason of a correction (issue #2820): each distinct
 * reason once, in the order the lines state them, joined with "; ". A text
 * longer than {@link CORRECTION_REASON_MAX_LENGTH} keeps as many whole reasons
 * as fit with "; …" after them, so a reason is never cut through; only a first
 * reason too long on its own is cut inside, with "…". `null` with nothing to
 * name.
 */
export function joinCorrectionReasons(reasons: readonly string[]): string | null {
  const distinct = [...new Set(reasons.map((r) => r.trim()).filter((r) => r.length > 0))];
  if (distinct.length === 0) return null;
  const joined = distinct.join(SEPARATOR);
  if (joined.length <= CORRECTION_REASON_MAX_LENGTH) return joined;
  const tail = `${SEPARATOR}${ELLIPSIS}`;
  const kept: string[] = [];
  for (const reason of distinct) {
    if ([...kept, reason].join(SEPARATOR).length + tail.length > CORRECTION_REASON_MAX_LENGTH) break;
    kept.push(reason);
  }
  if (kept.length > 0) return `${kept.join(SEPARATOR)}${tail}`;
  return `${distinct[0]!.slice(0, CORRECTION_REASON_MAX_LENGTH - ELLIPSIS.length)}${ELLIPSIS}`;
}

/**
 * What caused a correction (issue #2820), from what its caller sent: a parcel
 * refused and never delivered, goods returned, a complaint settled with a
 * price reduction, or more than one of them — a correction carrying both kinds
 * of line, or a line returned in full after the complaints it folds in. A
 * correction crediting only the order's charges credits them for a return.
 */
export function correctionCauseOf(input: CorrectiveInvoiceInput): CorrectionCause {
  const reduced = input.lines.some((l) => l.basis === 'price_reduction');
  const returned = input.lines.some((l) => l.basis !== 'price_reduction');
  const folded = input.lines.some((l) => l.basis !== 'price_reduction' && (l.includedComplaints?.length ?? 0) > 0);
  if (reduced && (returned || input.deliveryRefused === true)) return 'mixed';
  if (reduced) return 'complaint';
  if (folded) return 'mixed';
  if (input.deliveryRefused === true) return 'refused_parcel';
  return 'return';
}
