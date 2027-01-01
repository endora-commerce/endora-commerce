import { lineAmountHalfUp, moneySum, vatByRate, type QuoteTaxRateStatus } from '@endora-commerce/contracts';

/** What a quote reply says about its VAT (issue #3166). */
export interface QuoteTaxRates {
  readonly taxRate?: number | undefined;
  /** Absent on an older backend: one rate. */
  readonly taxRateStatus?: QuoteTaxRateStatus | undefined;
}

/**
 * The rate a line is shown at, a fraction. `null` when the quote's VAT is not
 * known — the quote became an order whose rates cannot be read — and then the
 * screen shows net amounts and no VAT.
 */
export function lineTaxRate(quote: QuoteTaxRates, line: { readonly taxRate?: number | undefined }): number | null {
  if (quote.taxRateStatus === 'unknown') return null;
  return quote.taxRateStatus === 'mixed' ? (line.taxRate ?? null) : (quote.taxRate ?? 0);
}

export interface QuoteTotals {
  readonly net: number;
  /** `null` when the VAT is not known, with `gross`. */
  readonly tax: number | null;
  readonly gross: number | null;
  /** The VAT rows to print: one per rate; none on a quote with no VAT. */
  readonly vatRows: ReadonlyArray<{ readonly rate: number; readonly vat: number }>;
}

/**
 * A quote's net, VAT and gross as the admin screens show them (issue #417):
 * the net is the lines' agreed prices × quantities summed exactly, the VAT per
 * rate (a fraction) on the sum of the nets at that rate, half-up, and the gross
 * their sum — the rule the order the quote converts into applies. `null` unless
 * every line is priced. Each figure is a two-place decimal, held by a number
 * losslessly; on doubles 0.70 at 5 % showed a VAT of 0.03.
 */
export function quoteTotals(
  lines: ReadonlyArray<{ agreedUnitPrice: number | string | null; quantity: number; taxRate?: number | undefined }>,
  quote: QuoteTaxRates,
): QuoteTotals | null {
  if (lines.some((line) => line.agreedUnitPrice === null)) return null;
  const nets = lines.map((line) => lineAmountHalfUp(line.agreedUnitPrice!, line.quantity));
  const rates = lines.map((line) => lineTaxRate(quote, line));
  const vat = vatOf(nets, rates);
  if (vat === null) return { net: Number(moneySum(nets)), tax: null, gross: null, vatRows: [] };
  const rows = vat.rows.map((row) => ({ rate: Number(row.rate), vat: Number(row.vat) }));
  return {
    net: Number(vat.net),
    tax: Number(vat.vat),
    gross: Number(vat.gross),
    vatRows: rows.length > 1 ? rows : rows.filter((row) => row.rate > 0),
  };
}

/** The one VAT method over nets and their rates; `null` when any rate is not known. */
export function vatOf(
  nets: ReadonlyArray<string | number>,
  rates: ReadonlyArray<number | null>,
): ReturnType<typeof vatByRate> | null {
  if (rates.some((rate) => rate === null)) return null;
  return vatByRate(
    nets.map((net, index) => ({ net, rate: rates[index]! })),
    'fraction',
  );
}

/** The lines' prices × quantities, summed exactly, as a two-place decimal. */
export function quoteNet(lines: ReadonlyArray<{ price: number | string; quantity: number }>): string {
  return moneySum(lines.map((line) => lineAmountHalfUp(line.price, line.quantity)));
}
