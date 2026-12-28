import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';

/** Why the stock of deleted variants is read across organizations, in the audit log. */
export const RETIRED_VARIANTS_REASON = 'inventory retired variants';

/** Products asked for their variants in one read of `catalog`. */
const PRODUCTS_PER_READ = 200;

/**
 * {@link retireDeletedVariants} for every product with variant stock: the events missed while
 * `inventory` was off. The caller has a system scope: at boot it is the one the platform opened.
 */
export async function retireAllDeletedVariants(
  emFactory: () => EntityManager,
  products: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
): Promise<void> {
  const rows = (await emFactory().execute(
    `select distinct product_id from stock_levels where variant_id is not null and retired_at is null order by product_id`,
  )) as Array<{ product_id: string }>;
  for (let at = 0; at < rows.length; at += PRODUCTS_PER_READ) {
    await retireIn(emFactory(), products, rows.slice(at, at + PRODUCTS_PER_READ).map((row) => row.product_id));
  }
}

/**
 * Marks the stock rows of the variants a product no longer has, so they count nowhere (issue
 * #3558). The rows stay: an order may still hold a reservation on them, and its release needs
 * them. Deleting variants never returns a product to shared stock, because the product's own
 * quantity may be long out of date; an operator does that on purpose.
 */
export function retireDeletedVariants(
  emFactory: () => EntityManager,
  products: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  productIds: readonly string[],
): Promise<void> {
  return withSystemScope(RETIRED_VARIANTS_REASON, () => retireIn(emFactory(), products, productIds));
}

async function retireIn(
  em: EntityManager,
  products: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  productIds: readonly string[],
): Promise<void> {
  // The rows before the variants: a variant created and stocked meanwhile is not taken for a
  // deleted one.
  const rows = (await em.execute(
    `select distinct variant_id from stock_levels
      where product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)
        and variant_id is not null and retired_at is null`,
    [JSON.stringify(productIds)],
  )) as Array<{ variant_id: string }>;
  if (rows.length === 0) return;
  const live = new Set((await products.listVariantsByProductIds([...productIds])).map((variant) => variant.id));
  const deleted = rows.map((row) => row.variant_id).filter((id) => !live.has(id));
  if (deleted.length === 0) return;
  // command-coverage-ignore: follows the audited deletion of the variant in `catalog`; the
  // quantities stay as they are.
  await em.execute(
    `update stock_levels set retired_at = now()
      where product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid) and retired_at is null
        and variant_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
    [JSON.stringify(productIds), JSON.stringify(deleted)],
  );
}
