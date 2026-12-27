import type { CatalogProductReadPort, CatalogProductRecord } from './catalog.js';

/**
 * Issue #3558 — the one rule for the variant a line names. A product sold in variants
 * (`type: 'configurable'`) is ordered as one of them, so a line of it names a variant, and a line
 * may name only a variant its own product has now. `carts`, `orders`, `shopping_lists` and
 * `quote_requests` all ask {@link findLineVariantProblems} and answer {@link lineVariantRefusal}.
 */
export type LineVariantCode = 'PRODUCT_VARIANT_REQUIRED' | 'PRODUCT_VARIANT_NOT_FOUND';

export interface LineVariantProduct {
  readonly id: string;
  readonly type: CatalogProductRecord['type'];
  readonly sku: string;
}

export interface LineVariantProblem {
  /** The line's place in the list that was asked about. */
  readonly index: number;
  readonly code: LineVariantCode;
  readonly productId: string;
  readonly variantId: string | null;
  /** The product's SKU: the buyer reads it in the refusal. */
  readonly sku: string;
}

/**
 * The lines whose variant is missing or is not one of the product's, in line order. A configurable
 * product without a single variant is a problem on every line: it cannot be sold. Reads the
 * variants once, and only when a line names one. No policy: the caller has vetted the products.
 */
export async function findLineVariantProblems(
  reads: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  lines: ReadonlyArray<{ readonly product: LineVariantProduct; readonly variantId?: string | null | undefined }>,
): Promise<LineVariantProblem[]> {
  const parents = [...new Set(lines.flatMap((line) => (line.variantId ? [line.product.id] : [])))];
  const parentOf = new Map(
    parents.length === 0
      ? []
      : (await reads.listVariantsByProductIds(parents)).map((variant) => [variant.id, variant.parentProductId]),
  );
  return lines.flatMap(({ product, variantId }, index): LineVariantProblem[] => {
    const problem = { index, productId: product.id, sku: product.sku };
    if (variantId) {
      return parentOf.get(variantId.toLowerCase()) === product.id
        ? []
        : [{ ...problem, code: 'PRODUCT_VARIANT_NOT_FOUND', variantId }];
    }
    return product.type === 'configurable' ? [{ ...problem, code: 'PRODUCT_VARIANT_REQUIRED', variantId: null }] : [];
  });
}

/**
 * The refusal for the first problem, `null` without one: status 422, the code, the English sentence
 * and `details`, which name every line in `lines`. A module wraps it in its `HttpError`.
 */
export function lineVariantRefusal(problems: readonly LineVariantProblem[]): {
  status: 422;
  code: LineVariantCode;
  message: string;
  details: { productId: string; variantId: string | null; sku: string; lines: readonly LineVariantProblem[] };
} | null {
  const first = problems[0];
  if (!first) return null;
  return {
    status: 422,
    code: first.code,
    message:
      first.code === 'PRODUCT_VARIANT_REQUIRED'
        ? `Product ${first.sku} is sold in variants. Choose one of them.`
        : `The chosen variant of product ${first.sku} is no longer available. Choose another one.`,
    details: { productId: first.productId, variantId: first.variantId, sku: first.sku, lines: problems },
  };
}
