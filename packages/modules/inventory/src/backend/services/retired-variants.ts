import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { AvailabilityNotification } from '../entities/availability-notification.entity.js';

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
  // Also the products only a back-in-stock request names a variant of (issue #3793).
  const rows = (await emFactory().execute(
    `select product_id from stock_levels where variant_id is not null and retired_at is null
     union
     select product_id from availability_notifications where variant_id is not null and status = 'queued'
     order by product_id`,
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
 *
 * The back-in-stock requests still queued for those variants are cancelled, without a message
 * ({@link cancelRequestsOfDeletedVariants}, issue #3793). A variant is "no longer had" only when
 * `catalog` does not know it at all: deleting a variant removes it for good, and a variant deleted
 * with its product is still listed, so nothing that can come back loses its requests here.
 */
export function retireDeletedVariants(
  emFactory: () => EntityManager,
  products: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  productIds: readonly string[],
): Promise<void> {
  return withSystemScope(RETIRED_VARIANTS_REASON, () => retireIn(emFactory(), products, productIds));
}

/**
 * {@link retireDeletedVariants} for the products a write has just switched to stock per variant,
 * called once that write has committed (issue #3793). The switch moves a deleted variant's
 * reservation to a row of that variant; this retires the row, as the clean-up after the deletion
 * would have done had the write come first.
 *
 * Never throws: the write is stored, and a failure here is logged. The catch-up at the next start
 * retires what is left ({@link retireAllDeletedVariants}).
 */
export async function retireSwitchedProducts(
  emFactory: () => EntityManager,
  products: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  productIds: readonly string[],
  log?: Pick<PlatformLogger, 'error'>,
): Promise<void> {
  if (productIds.length === 0) return;
  try {
    await retireDeletedVariants(emFactory, products, productIds);
  } catch (err) {
    const message = 'inventory: the stock rows of deleted variants were not retired after a switch to stock per variant; the next start retires them';
    const fields = { module: 'inventory', event: 'inventory.retired_variants.after_switch_failed', productIds };
    if (log) log.error({ ...fields, err }, message);
    else console.warn(JSON.stringify({ level: 'warn', msg: message, ...fields, error: String(err) }));
  }
}

async function retireIn(
  em: EntityManager,
  products: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  productIds: readonly string[],
): Promise<void> {
  // The rows and the requests before the variants: a variant created meanwhile, and stocked or
  // asked for, is not taken for a deleted one.
  const rows = (await em.execute(
    `select distinct variant_id from stock_levels
      where product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)
        and variant_id is not null and retired_at is null`,
    [JSON.stringify(productIds)],
  )) as Array<{ variant_id: string }>;
  const asked = await em.find(
    AvailabilityNotification,
    { productId: { $in: [...productIds] }, variantId: { $ne: null }, status: 'queued', notifiedAt: null },
    { fields: ['variantId'] },
  );
  if (rows.length === 0 && asked.length === 0) return;
  const live = new Set((await products.listVariantsByProductIds([...productIds])).map((variant) => variant.id));
  const gone = (ids: Iterable<string>): string[] => [...new Set(ids)].filter((id) => !live.has(id));
  const deleted = gone(rows.map((row) => row.variant_id));
  if (deleted.length > 0) {
    // command-coverage-ignore: follows the audited deletion of the variant in `catalog`; the
    // quantities stay as they are.
    await em.execute(
      `update stock_levels set retired_at = now()
        where product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid) and retired_at is null
          and variant_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
      [JSON.stringify(productIds), JSON.stringify(deleted)],
    );
  }
  await cancelRequestsOfDeletedVariants(em, productIds, gone(asked.map((request) => request.variantId!)));
}

/**
 * Cancels the queued back-in-stock requests of `productIds` for `variantIds`, variants the product
 * no longer has (issue #3793). Nobody is told: the request shows as cancelled, as one closed for a
 * deleted product does.
 *
 * One conditional statement, so it never overwrites a request already told. A request whose
 * message is being sent at the same moment may be cancelled here; the restock then records it
 * notified, because the message did go out (`AvailabilityWorker`).
 */
export async function cancelRequestsOfDeletedVariants(
  em: EntityManager,
  productIds: readonly string[],
  variantIds: readonly string[],
): Promise<void> {
  if (variantIds.length === 0) return;
  // command-coverage-ignore: follows the audited deletion of the variant in `catalog`; delivery
  // bookkeeping of the back-in-stock queue, as the restock's own cancellations are.
  await em.nativeUpdate(
    AvailabilityNotification,
    { productId: { $in: [...productIds] }, variantId: { $in: [...variantIds] }, status: 'queued', notifiedAt: null },
    { status: 'cancelled', notifiedAt: new Date() },
  );
}
