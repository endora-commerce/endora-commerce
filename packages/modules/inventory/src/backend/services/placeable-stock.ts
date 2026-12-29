import type { EntityManager } from '@mikro-orm/postgresql';
import { perVariantProducts } from './stock-scope.js';

/** What an order can still take, by stock row. */
export interface PlaceableStock {
  /** The products whose variants each have their own stock; the others share the product's. */
  perVariant: ReadonlySet<string>;
  /** `onHand - reserved` by {@link placeableStockKey}; a missing row is 0. It can be negative. */
  available: ReadonlyMap<string, number>;
}

/** The key of a stock row: `variantId` is `null` while the variants share the product's stock. */
export const placeableStockKey = (productId: string, variantId: string | null, warehouseId: string): string =>
  `${productId}|${variantId ?? ''}|${warehouseId}`.toLowerCase();

/**
 * What an order can take of `productIds` in `warehouseIds` now, counted as the placement counts it
 * under its lock (`InventoryReservationApplyService.lockStockForPlacement`), in one read per batch.
 * The one place that tells a shopper what can be ordered: it takes the reservations off.
 */
export async function readPlaceableStock(
  em: EntityManager,
  productIds: readonly string[],
  warehouseIds: readonly string[],
): Promise<PlaceableStock> {
  const perVariant = await perVariantProducts(em, productIds);
  const rows = (await em.execute(
    `select product_id, variant_id, warehouse_id, on_hand, reserved, retired_at is not null as retired
       from stock_levels
      where product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)
        and warehouse_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
    [JSON.stringify([...new Set(productIds)]), JSON.stringify([...new Set(warehouseIds)])],
  )) as Array<{
    product_id: string;
    variant_id: string | null;
    warehouse_id: string;
    on_hand: number | string;
    reserved: number | string;
    retired: boolean;
  }>;
  const available = new Map<string, number>();
  const place = (row: (typeof rows)[number]): string => `${row.product_id}|${row.warehouse_id}`;
  const productRows = new Set(rows.filter((row) => row.variant_id === null).map(place));
  for (const row of rows) {
    const shared = !perVariant.has(row.product_id);
    // Variants on their own: the product's row and a deleted variant's sell nothing. Shared stock:
    // the reservations of every row are taken off the product's, which must be there to sell.
    if (shared ? !productRows.has(place(row)) : row.variant_id === null || row.retired) continue;
    const key = placeableStockKey(row.product_id, shared ? null : row.variant_id, row.warehouse_id);
    const onHand = shared && row.variant_id !== null ? 0 : Number(row.on_hand);
    available.set(key, (available.get(key) ?? 0) + onHand - Number(row.reserved));
  }
  return { perVariant, available };
}
