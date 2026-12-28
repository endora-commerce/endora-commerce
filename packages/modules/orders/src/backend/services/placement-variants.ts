import {
  ERROR_CODES,
  findLineVariantProblems,
  lineVariantRefusal,
  type CartItemRecord,
  type CatalogProductReadPort,
  type LineVariantProduct,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * Issue #3558 — an order line of a product sold in variants names one its product has now. Asked
 * before the first side effect, so a refusal leaves the basket as it was. A line of a product that
 * is unavailable is not judged here: the minimum check refuses it.
 *
 * A line priced by a quote answers `409 QUOTE_AWAITING_SELLER`: the buyer cannot choose a variant
 * on it without losing the agreed price, and the seller sets it on the quote.
 */
export async function refuseLinesWithoutVariant(
  reads: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  items: ReadonlyArray<Pick<CartItemRecord, 'id' | 'productId' | 'variantId' | 'quoteRequestId'>>,
  productById: ReadonlyMap<string, LineVariantProduct>,
): Promise<void> {
  const judged = items.flatMap((item) => {
    const product = productById.get(item.productId);
    return product ? [{ item, product, variantId: item.variantId }] : [];
  });
  const problems = await findLineVariantProblems(reads, judged);
  if (problems.length === 0) return;
  const quoted = problems.find((problem) => judged[problem.index]!.item.quoteRequestId != null);
  if (quoted) {
    throw new HttpError(
      409,
      ERROR_CODES.QUOTE_AWAITING_SELLER,
      'The seller has to complete the quote before it can be ordered.',
      { quoteRequestId: judged[quoted.index]!.item.quoteRequestId, lines: problems },
    );
  }
  const refusal = lineVariantRefusal(problems)!;
  throw new HttpError(refusal.status, refusal.code, refusal.message, refusal.details);
}
