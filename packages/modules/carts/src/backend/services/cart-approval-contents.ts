import { createHash } from 'node:crypto';
import { unitPriceHalfUp } from '@endora-commerce/contracts';

/** One basket line as far as an approval covers it. */
export interface ApprovedContentsLine {
  readonly productId: string;
  readonly variantId?: string | null;
  readonly quantity: number;
  readonly unitPrice: string | number;
  readonly currency: string;
}

/** Who the basket is bought for: its *Buying for* payer and that link's terms. */
export interface ApprovedContentsPayer {
  readonly buyingForOrganizationId?: string | null;
  readonly buyingForTerms?: 'buyer' | 'payer' | null;
}

/**
 * The fingerprint of what an approval covers: every line's product, variant,
 * quantity and unit price (with its currency), and the payer the basket is
 * bought for. `CartApprovalService.approve` stores it beside the `approved`
 * state, and placement orders an approved basket only while the basket still
 * answers the same fingerprint (`basketAwaitsApproval`).
 *
 * The lines are a multiset: their order in the basket and their ids are not
 * part of what was approved, so they are sorted on their canonical form. A unit
 * price is compared at its four stored places (`unitPriceHalfUp`), so
 * `10.5` and `10.5000` are one price.
 */
export function approvedContentsFingerprint(
  payer: ApprovedContentsPayer,
  lines: readonly ApprovedContentsLine[],
): string {
  const canonicalLines = lines
    .map((line) =>
      JSON.stringify([
        line.productId,
        line.variantId ?? null,
        line.quantity,
        unitPriceHalfUp(line.unitPrice),
        line.currency,
      ]),
    )
    .sort();
  const canonical = JSON.stringify({
    payer: [payer.buyingForOrganizationId ?? null, payer.buyingForTerms ?? null],
    lines: canonicalLines,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
