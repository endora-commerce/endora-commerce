import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';

/**
 * Marks the stock rows of the variants a product no longer has, so they count nowhere (issue
 * #3558). The rows stay: an order may still hold a reservation on them, and its release needs
 * them. Deleting variants never returns a product to shared stock, because the product's own
 * quantity may be long out of date; an operator does that on purpose.
 */
export function retireDeletedVariants(
  emFactory: () => EntityManager,
  products: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  productId: string,
): Promise<void> {
  return withSystemScope('inventory retired variants', async () => {
    const em = emFactory();
    // The rows before the variants: a variant created and stocked meanwhile is not taken for a
    // deleted one.
    const rows = (await em.execute(
      `select distinct variant_id from stock_levels
        where product_id = ? and variant_id is not null and retired_at is null`,
      [productId],
    )) as Array<{ variant_id: string }>;
    if (rows.length === 0) return;
    const live = new Set((await products.listVariantsByProductIds([productId])).map((variant) => variant.id));
    const deleted = rows.map((row) => row.variant_id).filter((id) => !live.has(id));
    if (deleted.length === 0) return;
    // command-coverage-ignore: follows the audited deletion of the variant in `catalog`; the
    // quantities stay as they are.
    await em.execute(
      `update stock_levels set retired_at = now()
        where product_id = ? and retired_at is null
          and variant_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
      [productId, JSON.stringify(deleted)],
    );
  });
}
