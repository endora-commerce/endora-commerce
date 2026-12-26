import { StorefrontApiError } from '../api/client';

/** What a shopping-list row shows of its product. */
export interface ShoppingListProductSummary {
  name: string;
  sku: string;
  slug: string;
  variants: ReadonlyArray<{ id: string; sku: string }>;
}

/**
 * Each distinct product of a shopping list, read once. A product the catalog answers 404 for (it left
 * the sales channel, was archived or removed) maps to `null`, which the row words as no longer
 * available. Any other failure, a timeout or a server error, is not that answer, so it propagates
 * and the page fails as any other failed read does (review of #3409).
 */
export async function resolveShoppingListProducts(
  productIds: readonly string[],
  read: (productId: string) => Promise<ShoppingListProductSummary>,
): Promise<Map<string, ShoppingListProductSummary | null>> {
  const unique = [...new Set(productIds)];
  const entries = await Promise.all(
    unique.map(async (id): Promise<[string, ShoppingListProductSummary | null]> => {
      try {
        const product = await read(id);
        return [id, { name: product.name, sku: product.sku, slug: product.slug, variants: product.variants.map(({ id: variantId, sku }) => ({ id: variantId, sku })) }];
      } catch (err) {
        if (err instanceof StorefrontApiError && err.status === 404) return [id, null];
        throw err;
      }
    }),
  );
  return new Map(entries);
}
