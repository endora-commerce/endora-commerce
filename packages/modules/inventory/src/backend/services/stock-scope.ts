import type { EntityManager } from '@mikro-orm/postgresql';
import { StockAllocation } from '../entities/stock-allocation.entity.js';
import { StockLevel } from '../entities/stock-level.entity.js';
import { LockMode, QueryOrder } from '@mikro-orm/core';
import { lockStockLevels } from './stock-level-locks.js';

/**
 * Whose stock a variant uses — the one place that decides it (issue #3558).
 *
 * - **Shared**, the default: the product's own rows (`variant_id is null`) serve every variant.
 *   What is available in a warehouse is the product row's `on_hand` less the `reserved` of every
 *   row of the product there; a variant row can still carry reservations from an earlier time.
 * - **Per variant**: each variant uses only its own rows, and the product's row counts in no total.
 *
 * Decided per product, over all warehouses. A product becomes per variant when somebody writes a
 * quantity for one of its variants ({@link switchToPerVariant}), never through a reservation, and
 * shared again only when an operator asks for it.
 *
 * **Locks.** A placement holds {@link lockProductsForReading} on its products and a switch holds
 * the exclusive counterpart, so neither sees half of the other. The order is the same everywhere:
 * products, then `stock_allocations` by id, then `stock_levels` (`stock-level-locks.ts`).
 */
export type ProductStockMode = 'shared' | 'per_variant';

/** The advisory-lock class of a product's stock mode. */
const PRODUCT_LOCK_CLASS = 3558;
/**
 * Products are locked by bucket, so a very large basket or import takes at most this many locks
 * and never fills PostgreSQL's lock table. Two products of one bucket share a lock: placements do
 * not block each other, and a switch may wait for the placement of a neighbour.
 */
const PRODUCT_LOCK_BUCKETS = 255;

/**
 * The SQL condition for the rows of `stock_levels` that count, over the alias `alias`: the
 * product's row while the variants share it, the variants' own rows otherwise, and never the row
 * of a deleted variant. Every sum of `on_hand` uses it.
 */
export function countedRows(alias: string): string {
  if (!/^("[a-z_]+"|[a-z_]+)$/.test(alias)) throw new Error(`countedRows: "${alias}" is not an alias.`);
  return (
    `(${alias}.retired_at is null and (${alias}.variant_id is null) = ` +
    `(not exists (select 1 from inventory_per_variant_products pv where pv.product_id = ${alias}.product_id)))`
  );
}

/** Which of `productIds` count stock per variant; the others share it. */
export async function perVariantProducts(em: EntityManager, productIds: readonly string[]): Promise<Set<string>> {
  if (productIds.length === 0) return new Set();
  const rows = (await em.execute(
    `select product_id from inventory_per_variant_products
      where product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
    [JSON.stringify([...new Set(productIds)])],
  )) as Array<{ product_id: string }>;
  return new Set(rows.map((row) => row.product_id));
}

export async function productStockMode(em: EntityManager, productId: string): Promise<ProductStockMode> {
  return (await perVariantProducts(em, [productId])).size > 0 ? 'per_variant' : 'shared';
}

async function lockProducts(em: EntityManager, productIds: readonly string[], mode: 'shared' | 'exclusive'): Promise<void> {
  if (productIds.length === 0) return;
  const lock = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  // The buckets are sorted in a subquery that `offset 0` keeps apart, so the locks are taken in
  // that order: two transactions with the same products never wait for each other in a circle.
  await em.execute(
    `select ${lock}(${PRODUCT_LOCK_CLASS}, b.bucket) from (
       select distinct hashtext(id) & ${PRODUCT_LOCK_BUCKETS} as bucket
         from jsonb_array_elements_text(?::jsonb) as id order by 1 offset 0) b`,
    [JSON.stringify([...new Set(productIds.map((id) => id.toLowerCase()))])],
  );
}

/** Holds the stock mode of `productIds` as it is until `em`'s transaction ends. Placements do not block each other. */
export function lockProductsForReading(em: EntityManager, productIds: readonly string[]): Promise<void> {
  return lockProducts(em, productIds, 'shared');
}

/** Waits for the placements of `productIds` that are under way, and keeps new ones out until `em`'s transaction ends. */
export function lockProductsForSwitch(em: EntityManager, productIds: readonly string[]): Promise<void> {
  return lockProducts(em, productIds, 'exclusive');
}

/** What a switch to per-variant stock did to one product. */
export interface PerVariantSwitch {
  productId: string;
  /** The open reservations that moved from the product's row to the row of the variant they name. */
  movedAllocationIds: string[];
}

/**
 * Makes `productIds` count stock per variant, and answers those that did not before. Called by a
 * write of a variant's quantity **before** it locks any stock row.
 *
 * An open reservation on the product's row that names a variant moves to that variant's row, or
 * the same pieces would be sold twice. A variant may then hold more reservations than stock: that
 * is the true state, and it is neither refused nor cut. A reservation that names no variant stays
 * on the product's row until it is released.
 */
export async function switchToPerVariant(em: EntityManager, productIds: readonly string[]): Promise<PerVariantSwitch[]> {
  const ids = [...new Set(productIds)];
  const known = await perVariantProducts(em, ids);
  const candidates = ids.filter((id) => !known.has(id));
  if (candidates.length === 0) return [];
  await lockProductsForSwitch(em, candidates);
  // Asked again under the lock: another write may have switched the product meanwhile.
  const switched = await perVariantProducts(em, candidates);
  const products = candidates.filter((id) => !switched.has(id)).sort();
  if (products.length === 0) return [];

  // command-coverage-ignore: part of the stock write that calls it, inside that Command's
  // transaction; the Command records what is answered here.
  await em.execute(
    `insert into inventory_per_variant_products (product_id, created_at)
     select (jsonb_array_elements_text(?::jsonb))::uuid, now() on conflict do nothing`,
    [JSON.stringify(products)],
  );

  const shared = await em.find(StockLevel, { productId: { $in: products }, variantId: null }, { fields: ['id'] });
  const allocations =
    shared.length === 0
      ? []
      : await em.find(
          StockAllocation,
          { stockLevelId: { $in: shared.map((row) => row.id) }, variantId: { $ne: null }, releasedAt: null },
          { lockMode: LockMode.PESSIMISTIC_WRITE, orderBy: { id: QueryOrder.ASC }, refresh: true },
        );
  const moved = new Map<string, string[]>(products.map((id) => [id, []]));
  if (allocations.length > 0) {
    const levels = await lockStockLevels(em, { productId: { $in: products } });
    const byId = new Map(levels.map((level) => [level.id, level]));
    const key = (productId: string, variantId: string, warehouseId: string): string =>
      `${productId}|${variantId}|${warehouseId}`;
    const ofVariant = new Map(
      levels.flatMap((level) => (level.variantId ? [[key(level.productId, level.variantId, level.warehouseId), level]] : [])),
    );
    for (const allocation of allocations) {
      const from = byId.get(allocation.stockLevelId!)!;
      const at = key(from.productId, allocation.variantId!, from.warehouseId);
      let to = ofVariant.get(at);
      if (!to) {
        to = em.create(StockLevel, {
          productId: from.productId,
          variantId: allocation.variantId!,
          warehouseId: from.warehouseId,
          onHand: 0,
          reserved: 0,
        });
        em.persist(to);
        ofVariant.set(at, to);
      }
      from.reserved = Math.max(0, from.reserved - allocation.quantity);
      to.reserved += allocation.quantity;
      allocation.stockLevelId = to.id;
      moved.get(from.productId)!.push(allocation.id);
    }
    await em.flush();
  }
  return products.map((productId) => ({ productId, movedAllocationIds: moved.get(productId)! }));
}
