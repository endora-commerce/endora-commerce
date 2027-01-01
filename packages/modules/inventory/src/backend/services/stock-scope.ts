import type { InventoryStockReadPort } from '@endora-commerce/contracts';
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
 * the exclusive counterpart, so neither sees half of the other. A write of a variant's quantity
 * holds one of the two as well, and reads the mode under it ({@link switchToPerVariant}). The order is the same everywhere:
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
const PRODUCT_LOCK_BUCKETS = 256;

/** The lock a product shares with the others of its bucket. */
export function productLockBucket(productId: string): number {
  let hash = 0;
  for (const char of productId.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % PRODUCT_LOCK_BUCKETS;
}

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

/** Takes the locks of all `productIds` in one statement; a bucket with an exclusive product is locked exclusively. */
async function lockProducts(em: EntityManager, productIds: readonly string[], exclusive: (productId: string) => boolean): Promise<void> {
  if (productIds.length === 0) return;
  const buckets = new Map<number, boolean>();
  for (const id of productIds) {
    const bucket = productLockBucket(id);
    buckets.set(bucket, (buckets.get(bucket) ?? false) || exclusive(id));
  }
  // The buckets are sorted in a subquery that `offset 0` keeps apart, so the locks are taken in
  // that order: two transactions with the same products never wait for each other in a circle.
  await em.execute(
    `select case when b.exclusive then pg_advisory_xact_lock(${PRODUCT_LOCK_CLASS}, b.bucket)
                 else pg_advisory_xact_lock_shared(${PRODUCT_LOCK_CLASS}, b.bucket) end
       from (select bucket, exclusive from jsonb_to_recordset(?::jsonb) as x(bucket int, exclusive boolean)
              order by bucket offset 0) b`,
    [JSON.stringify([...buckets].map(([bucket, isExclusive]) => ({ bucket, exclusive: isExclusive })))],
  );
}

/** Holds the stock mode of `productIds` as it is until `em`'s transaction ends. Placements do not block each other. */
export function lockProductsForReading(em: EntityManager, productIds: readonly string[]): Promise<void> {
  return lockProducts(em, productIds, () => false);
}

/** Waits for the placements of `productIds` that are under way, and keeps new ones out until `em`'s transaction ends. */
export function lockProductsForSwitch(em: EntityManager, productIds: readonly string[]): Promise<void> {
  return lockProducts(em, productIds, () => true);
}

/** Both of the above for one transaction, in one statement, so the locks are taken in their one order. */
export function lockProductsForRun(em: EntityManager, products: { toSwitch: readonly string[]; toRead: readonly string[] }): Promise<void> {
  const exclusive = new Set(products.toSwitch);
  return lockProducts(em, [...exclusive, ...products.toRead], (id) => exclusive.has(id));
}

/** The pieces of one product in one warehouse. */
export interface WarehouseOnHand {
  warehouseId: string;
  onHand: number;
}

/**
 * The pieces of each product that count, per warehouse it has a row in. With `rows` `'shared'`, those
 * of the product's own rows, whether they count or not: for a product that has just been switched to
 * stock per variant they still hold what counted until then.
 */
export async function onHandByWarehouse(
  em: EntityManager,
  productIds: readonly string[],
  rows: 'counted' | 'shared' = 'counted',
): Promise<Map<string, WarehouseOnHand[]>> {
  const byProduct = new Map<string, WarehouseOnHand[]>();
  if (productIds.length === 0) return byProduct;
  const which = rows === 'counted' ? countedRows('sl') : 'sl.variant_id is null and sl.retired_at is null';
  for (const row of (await em.execute(
    `select sl.product_id, sl.warehouse_id, sum(sl.on_hand) as on_hand from stock_levels sl
      where sl.product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid) and ${which}
      group by sl.product_id, sl.warehouse_id`,
    [JSON.stringify([...new Set(productIds)])],
  )) as Array<{ product_id: string; warehouse_id: string; on_hand: string }>) {
    const list = byProduct.get(row.product_id) ?? [];
    list.push({ warehouseId: row.warehouse_id, onHand: Number(row.on_hand) });
    byProduct.set(row.product_id, list);
  }
  return byProduct;
}

/** The pieces of a product over its warehouses. */
export function sumOnHand(warehouses: readonly WarehouseOnHand[] | undefined): number {
  return (warehouses ?? []).reduce((sum, one) => sum + one.onHand, 0);
}

export interface OrderableStock {
  total: number;
  /** For a product that counts per variant; a variant without a row is absent and has none. */
  ofVariant: Map<string, number>;
}

/** What an order can still take of one stock in one warehouse. */
export interface OrderableStockRow {
  productId: string;
  /** `null` while the variants share the product's stock. */
  variantId: string | null;
  warehouseId: string;
  /** On hand less everything reserved there; below zero in a warehouse that owes pieces. */
  available: number;
}

/** The warehouses an order of an organization on a channel can draw from; none means that nothing can be ordered. */
export type OrderWarehouses = InventoryStockReadPort['listOrderWarehouses'];

/**
 * What `lockStockForPlacement` answers as `available`, for many products in one read and without its
 * locks. Over `warehouseIds`, or over all; a stock without a row has none and is absent.
 */
export async function orderableStockRows(
  em: EntityManager,
  productIds: readonly string[],
  warehouseIds?: readonly string[],
): Promise<OrderableStockRow[]> {
  if (productIds.length === 0) return [];
  const rows = (await em.execute(
    `select sl.product_id, sl.warehouse_id,
            case when pv.product_id is null then null else sl.variant_id end as stock_variant_id,
            case when bool_or(${countedRows('sl')})
                 then sum(case when ${countedRows('sl')} then sl.on_hand else 0 end) - sum(sl.reserved)
                 else 0 end as available
       from stock_levels sl
       left join inventory_per_variant_products pv on pv.product_id = sl.product_id
      where sl.product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)
        and (pv.product_id is null or ${countedRows('sl')})
        ${warehouseIds ? 'and sl.warehouse_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)' : ''}
      group by 1, 2, 3`,
    [JSON.stringify([...new Set(productIds)]), ...(warehouseIds ? [JSON.stringify(warehouseIds)] : [])],
  )) as Array<{ product_id: string; warehouse_id: string; stock_variant_id: string | null; available: string }>;
  return rows.map((row) => ({
    productId: row.product_id,
    variantId: row.stock_variant_id,
    warehouseId: row.warehouse_id,
    available: Number(row.available),
  }));
}

/**
 * The pieces of one product an order can still take, added up over {@link orderableStockRows}: never
 * less than nothing in a warehouse, because one that owes pieces takes none from another.
 */
export async function orderableStock(
  em: EntityManager,
  productId: string,
  warehouseIds?: readonly string[],
): Promise<OrderableStock> {
  const stock: OrderableStock = { total: 0, ofVariant: new Map() };
  for (const { variantId, available } of await orderableStockRows(em, [productId], warehouseIds)) {
    const pieces = Math.max(available, 0);
    stock.total += pieces;
    if (variantId) stock.ofVariant.set(variantId, (stock.ofVariant.get(variantId) ?? 0) + pieces);
  }
  return stock;
}

/** A product went back to shared stock while a variant's quantity waited for its lock; nothing is written. */
export class StockModeChangedError extends Error {
  constructor() {
    super('The product went back to shared stock while a quantity of its variant was being written.');
  }
}

/**
 * Runs a write that calls {@link switchToPerVariant}, again when the mode changed under it. A new
 * transaction, because the first holds the shared lock and two that both asked for the exclusive
 * one on top of it would wait for each other.
 */
export async function withStableStockMode<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof StockModeChangedError) || attempt === 5) throw error;
    }
  }
}

/** What a switch to per-variant stock did to one product. */
export interface PerVariantSwitch {
  productId: string;
  /** The open reservations that moved from the product's row to the row of the variant they name. */
  movedAllocationIds: string[];
  /** The pieces that counted until now, read under the product's lock. */
  countedBefore: number;
}

/**
 * Makes `productIds` count stock per variant, and answers those that did not before. Called by a
 * write of a variant's quantity **before** it locks any stock row.
 *
 * An open reservation on the product's row that names a variant moves to that variant's row, or
 * the same pieces would be sold twice. A variant may then hold more reservations than stock: that
 * is the true state, and it is neither refused nor cut. A reservation that names no variant stays
 * on the product's row until it is released.
 *
 * A reservation of a variant the product no longer has moves to a row of that variant too. The
 * caller retires such rows once its write has committed (`retireSwitchedProducts`, issue #3793),
 * reading the variants after the rows and outside this transaction, so a variant created meanwhile
 * is never taken for a deleted one. Until then the row holds what the write gave it, 0 unless the
 * write named that variant; the reservation keeps its row, so a cancellation still gives the
 * pieces back there.
 *
 * Every product is locked until the transaction ends: exclusively when it has to switch, shared when
 * it counts per variant already, so an operator who returns it to shared stock comes before the write
 * or after it, never in between. Throws {@link StockModeChangedError} for the first of the two: run
 * the write inside {@link withStableStockMode}.
 */
export async function switchToPerVariant(em: EntityManager, productIds: readonly string[]): Promise<PerVariantSwitch[]> {
  const ids = [...new Set(productIds)];
  const known = await perVariantProducts(em, ids);
  await lockProducts(em, ids, (id) => !known.has(id));
  // Asked again under the lock: another write may have changed the mode meanwhile.
  const now = await perVariantProducts(em, ids);
  if (ids.some((id) => known.has(id) && !now.has(id))) throw new StockModeChangedError();
  const products = ids.filter((id) => !now.has(id)).sort();
  if (products.length === 0) return [];
  const counted = new Map<string, number>();
  for (const row of (await em.execute(
    `select product_id, sum(on_hand) as on_hand from stock_levels sl
      where product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid) and ${countedRows('sl')} group by product_id`,
    [JSON.stringify(products)],
  )) as Array<{ product_id: string; on_hand: string }>) {
    counted.set(row.product_id, Number(row.on_hand));
  }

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
  return products.map((productId) => ({
    productId,
    movedAllocationIds: moved.get(productId)!,
    countedBefore: counted.get(productId) ?? 0,
  }));
}
