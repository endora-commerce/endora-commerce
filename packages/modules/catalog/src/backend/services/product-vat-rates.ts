import type { ProductType } from '@endora-commerce/contracts';

/**
 * The VAT rate of each product type for the buyer a read answers, as a
 * fraction; `null` when the resolution failed. The public routes hand it to the
 * reads that answer products inside a product — its links, the lines of a set
 * (issue #3164). Absent on a read that answers no rate.
 */
export type BuyerVatRates = (productTypes: readonly ProductType[]) => Promise<ReadonlyMap<ProductType, number> | null>;

/** `vatRate` of a product, by its type: `{}` where the read answers none, `null` where resolving it failed. */
export async function vatRateFieldFor(
  vatRates: BuyerVatRates | undefined,
  products: ReadonlyArray<{ readonly type: ProductType }>,
): Promise<(product: { readonly type: ProductType }) => { vatRate?: number | null }> {
  if (!vatRates || products.length === 0) return () => ({});
  const byType = await vatRates(products.map((product) => product.type));
  return (product) => ({ vatRate: byType === null ? null : (byType.get(product.type) ?? 0) });
}
