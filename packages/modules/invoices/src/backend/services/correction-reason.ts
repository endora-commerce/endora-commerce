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
/** What stands for the part of a reason left out. */
export const REASON_ELLIPSIS = '…';
const ELLIPSIS = REASON_ELLIPSIS;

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
 * One reason of a correction: its text, or its forms from the longest to the
 * shortest — a reason folding in complaints lists fewer of them in each
 * shorter form, and every form keeps the return and its day.
 */
export type CorrectionReasonForms = string | readonly string[];

/**
 * The document-level reason of a correction (issue #2820): each distinct
 * reason once, in the order the lines state them, joined with "; ", within
 * {@link CORRECTION_REASON_MAX_LENGTH} characters. A text too long first takes
 * the shorter forms of its reasons, the longest reason first, so a list of
 * complaints is shortened before any reason is dropped. Still too long, it
 * keeps as many whole reasons as fit with "; …" after them, or the first
 * reason alone when that fits whole; only a first reason too long on its own
 * is cut inside, with "…". `null` with nothing to name.
 */
export function joinCorrectionReasons(reasons: readonly CorrectionReasonForms[]): string | null {
  const seen = new Set<string>();
  const forms: string[][] = [];
  for (const reason of reasons) {
    const list = (typeof reason === 'string' ? [reason] : [...reason]).map((r) => r.trim()).filter((r) => r.length > 0);
    if (list.length === 0 || seen.has(list[0]!)) continue;
    seen.add(list[0]!);
    forms.push(list);
  }
  if (forms.length === 0) return null;
  const step = forms.map(() => 0);
  const current = () => forms.map((f, i) => f[step[i]!]!);
  const fits = (texts: readonly string[]) => texts.join(SEPARATOR).length <= CORRECTION_REASON_MAX_LENGTH;
  while (!fits(current())) {
    // The longest reason that still has a shorter form gives one step.
    let pick = -1;
    current().forEach((text, i) => {
      if (step[i]! < forms[i]!.length - 1 && (pick < 0 || text.length > current()[pick]!.length)) pick = i;
    });
    if (pick < 0) break;
    step[pick]! += 1;
  }
  const texts = current();
  if (fits(texts)) return texts.join(SEPARATOR);
  const tail = `${SEPARATOR}${ELLIPSIS}`;
  const kept: string[] = [];
  for (const text of texts) {
    if ([...kept, text].join(SEPARATOR).length + tail.length > CORRECTION_REASON_MAX_LENGTH) break;
    kept.push(text);
  }
  if (kept.length > 0) return `${kept.join(SEPARATOR)}${tail}`;
  if (texts[0]!.length <= CORRECTION_REASON_MAX_LENGTH) return texts[0]!;
  return `${texts[0]!.slice(0, CORRECTION_REASON_MAX_LENGTH - ELLIPSIS.length)}${ELLIPSIS}`;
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
