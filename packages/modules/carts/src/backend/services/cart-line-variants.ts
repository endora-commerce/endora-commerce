import {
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

/** The refusal of a whole basket, as placement refuses it: a basket that cannot be ordered cannot be sent for approval. */
export async function assertCartNamesVariants(
  reads: VariantReads,
  items: ReadonlyArray<{ id: string; productId: string; variantId?: string | null }>,
  products: readonly CatalogProductRecord[],
): Promise<void> {
  refuseProblems((await judge(reads, items, products)).problems);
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
