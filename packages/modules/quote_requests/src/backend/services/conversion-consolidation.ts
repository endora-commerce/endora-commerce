import { LINE_QUANTITY_MAX } from '@endora-commerce/contracts';

/**
 * A line a quote's conversion seeds into the basket: the shape `seedBasketFromApproved` builds per
 * quote line and hands to `carts.replaceItemsForCustomer` (`CartSeedLine`).
 *
 * It carries no packaging unit on purpose (`specs/205-quote-conversion-line-consolidation/` Q-2):
 * a quote line's `quantity` is already in base pieces, so lines quoted in different packaging units
 * sum correctly and merge, and the basket line they become carries none.
 */
export interface ConversionSeedLine {
  readonly productId: string;
  readonly variantId?: string;
  /** Base pieces, a positive whole number. */
  readonly quantity: number;
  /** The agreed unit price, numeric text (`numeric(14,4)`). */
  readonly unitPrice: string;
  readonly currency: string;
}

/**
 * `specs/205-quote-conversion-line-consolidation/` — folds the seed lines of one product at one
 * agreed price into one basket line, when the instance's `quote_requests.consolidate_lines_on_conversion`
 * setting is on for the basket's channel. Pure: it reads and writes nothing, so the quote, its
 * revisions and its PDF never change (D5, FR-021).
 *
 * - **Off** returns `lines` itself, so the off state is today's conversion by construction (FR-020).
 * - **On**, the merge key is product, variant (absent never equals present), the agreed unit price
 *   compared as a value (`Number`, the comparison `orders`' matchers use, so `'10.5'` and `'10.5000'`
 *   are one price), and currency (D2, D3). The packaging unit is not part of it (Q-2), nor the
 *   line's section, note or position. A merged line carries the summed quantity and the first
 *   member's price text, at the first member's position (FR-011, FR-013). Lines that differ in any
 *   part of the key stay apart and nothing is refused (FR-012). A line that merges with nothing is
 *   passed through as it is, and a merged line is its first member with the summed quantity, so a
 *   field added to the seed line later reaches the basket either way.
 * - A key whose summed quantity would pass {@link LINE_QUANTITY_MAX} is emitted unmerged, each line
 *   at its own position, because no basket line may hold that much (research R-5).
 *
 * The merge lives here, in the module that owns the quote, rather than in `carts`, whose seeding
 * keeps its "one line per seed line, never merged" rule for every other caller (D6).
 */
export function consolidateSeedLines<L extends ConversionSeedLine>(
  lines: readonly L[],
  options: { readonly consolidate: boolean },
): readonly L[] {
  if (!options.consolidate) return lines;

  const keyOf = (line: ConversionSeedLine): string =>
    `${line.productId}|${line.variantId ?? ''}|${Number(line.unitPrice)}|${line.currency}`;

  // First pass: every key's total and member count, so the cap is known before the first member
  // is emitted.
  const totals = new Map<string, number>();
  const members = new Map<string, number>();
  for (const line of lines) {
    const key = keyOf(line);
    totals.set(key, (totals.get(key) ?? 0) + line.quantity);
    members.set(key, (members.get(key) ?? 0) + 1);
  }

  // Second pass: each mergeable key once, at its first member's position.
  const emitted = new Set<string>();
  const out: L[] = [];
  for (const line of lines) {
    const key = keyOf(line);
    const total = totals.get(key) ?? line.quantity;
    if ((members.get(key) ?? 1) === 1 || total > LINE_QUANTITY_MAX) {
      out.push(line);
      continue;
    }
    if (emitted.has(key)) continue;
    emitted.add(key);
    out.push({ ...line, quantity: total });
  }
  return out;
}
