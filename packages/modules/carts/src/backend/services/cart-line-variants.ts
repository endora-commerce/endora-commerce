import {
  ERROR_CODES,
  findLineVariantProblems,
  lineVariantRefusal,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type LineVariantCode,
  type LineVariantProduct,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

type VariantReads = Pick<CatalogProductReadPort, 'listVariantsByProductIds'>;

/** Issue #3558 — a line of a product sold in variants names one of them, on every way into a cart. */
export async function refuseLineVariant(
  reads: VariantReads,
  product: LineVariantProduct,
  variantId: string | null | undefined,
): Promise<void> {
  refuseProblems(await findLineVariantProblems(reads, [{ product, variantId }]));
}

/** The stored lines whose variant is missing or gone, by line id. A line of an unknown product is not judged. */
export async function lineVariantCodes(
  reads: VariantReads,
  items: ReadonlyArray<{ id: string; productId: string; variantId?: string | null }>,
  products: readonly CatalogProductRecord[],
): Promise<Map<string, LineVariantCode>> {
  const { judged, problems } = await judge(reads, items, products);
  return new Map(problems.map((problem) => [judged[problem.index]!.id, problem.code]));
}

/** What the lines' variants are called in `language`, by variant id. A deleted variant has no name. */
export async function lineVariantNames(
  reads: Pick<CatalogProductReadPort, 'describeVariants'>,
  items: ReadonlyArray<{ variantId?: string | null }>,
  language: string,
): Promise<Map<string, { sku: string; label: string }>> {
  const ids = [...new Set(items.flatMap((item) => item.variantId ?? []))];
  if (ids.length === 0) return new Map();
  return new Map(
    (await reads.describeVariants(ids, [language])).map((variant) => [
      variant.variantId,
      { sku: variant.sku, label: variant.labels[language] ?? variant.sku },
    ]),
  );
}

/** Why a basket line of {@link lineVariantCodes} cannot be ordered, as the buyer reads it. */
export type LineVariantReason = 'variant_required' | 'variant_unavailable' | 'no_variants';

/** {@link lineVariantCodes} as reasons: `no_variants` where the product has none left to choose. */
export async function lineVariantReasons(
  reads: VariantReads,
  items: ReadonlyArray<{ id: string; productId: string; variantId?: string | null }>,
  products: readonly CatalogProductRecord[],
): Promise<Map<string, LineVariantReason>> {
  const { judged, problems } = await judge(reads, items, products);
  if (problems.length === 0) return new Map();
  const variants = await reads.listVariantsByProductIds([...new Set(problems.map((problem) => problem.productId))]);
  const choosable = new Set(variants.map((variant) => variant.parentProductId));
  const configurable = new Set(products.flatMap((product) => (product.type === 'configurable' ? [product.id] : [])));
  return new Map(
    problems.map((problem): [string, LineVariantReason] => [
      judged[problem.index]!.id,
      configurable.has(problem.productId) && !choosable.has(problem.productId)
        ? 'no_variants'
        : problem.code === 'PRODUCT_VARIANT_REQUIRED'
          ? 'variant_required'
          : 'variant_unavailable',
    ]),
  );
}

/**
 * The refusal of a whole basket, as placement refuses it: a basket that cannot be ordered cannot be
 * sent for approval. A line of a quote answers `409 QUOTE_AWAITING_SELLER`, as placement does.
 */
export async function assertCartNamesVariants(
  reads: VariantReads,
  items: ReadonlyArray<{ id: string; productId: string; variantId?: string | null; quoteRequestId?: string | null }>,
  products: readonly CatalogProductRecord[],
): Promise<void> {
  const { judged, problems } = await judge(reads, items, products);
  const refused = new Set(problems.map((problem) => judged[problem.index]!.id));
  const quoted = items.find((item) => item.quoteRequestId != null && refused.has(item.id));
  if (quoted) {
    throw new HttpError(
      409,
      ERROR_CODES.QUOTE_AWAITING_SELLER,
      'The seller has to complete the quote before it can be ordered.',
      { quoteRequestId: quoted.quoteRequestId, lines: problems },
    );
  }
  refuseProblems(problems);
}

async function judge(
  reads: VariantReads,
  items: ReadonlyArray<{ id: string; productId: string; variantId?: string | null }>,
  products: readonly CatalogProductRecord[],
) {
  const productById = new Map(products.map((product) => [product.id, product]));
  const judged = items.flatMap((item) => {
    const product = productById.get(item.productId);
    return product ? [{ id: item.id, product, variantId: item.variantId }] : [];
  });
  return { judged, problems: await findLineVariantProblems(reads, judged) };
}

function refuseProblems(problems: Parameters<typeof lineVariantRefusal>[0]): void {
  const refusal = lineVariantRefusal(problems);
  if (refusal) throw new HttpError(refusal.status, refusal.code, refusal.message, refusal.details);
}
