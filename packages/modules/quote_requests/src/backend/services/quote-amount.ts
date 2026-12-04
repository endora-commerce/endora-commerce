import {
  lineAmountHalfUp,
  moneySum,
  type QuoteRequestAgreement,
  type QuoteRequestAmount,
} from '@endora-commerce/contracts';

/** The fields of a stored line the amount is computed from. */
export interface QuoteAmountLine {
  quantity: number;
  agreedUnitPrice?: string | null;
  desiredUnitPrice?: string | null;
  lineCurrency: string;
}

/**
 * What a quote request is worth — the one rule (issue #456, owner ruling of
 * 2026-11-07; the shape and its wording are `quoteRequestAmountSchema`'s).
 *
 * Each line is valued at its agreed unit price, or the price the customer
 * asked for while none is agreed; `lineAmountHalfUp` makes the line value the
 * one rounding point, and the line values are added exactly. A line with
 * neither price adds nothing and is not agreed; with no price on any line
 * there is no amount at all.
 *
 * The quote desk list and `quoteRequestReadPort.amountOf` both answer with
 * this, passing the quote's `currency`; nothing outside this module computes it.
 */
export function quoteRequestAmount(lines: readonly QuoteAmountLine[], currency?: string): QuoteRequestAmount {
  const values: string[] = [];
  let agreedLines = 0;
  for (const line of lines) {
    const agreed = line.agreedUnitPrice ?? null;
    if (agreed !== null) agreedLines += 1;
    const price = agreed ?? line.desiredUnitPrice ?? null;
    if (price !== null) values.push(lineAmountHalfUp(price, line.quantity));
  }
  const agreement: QuoteRequestAgreement =
    lines.length > 0 && agreedLines === lines.length ? 'agreed' : agreedLines > 0 ? 'partial' : 'none';
  return {
    // No price on any line is no amount, not 0.00 (PO ruling of 2026-11-08).
    amount: values.length > 0 ? moneySum(values) : null,
    // `specs/199-quote-request-parties/` FR-024: the quote's stored currency; the first line's
    // only for a caller that has no quote at hand.
    currency: lines.length === 0 ? null : (currency ?? lines[0]!.lineCurrency),
    agreement,
  };
}
