import { LockMode, QueryOrder, type FilterQuery } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { StockLevel } from '../entities/stock-level.entity.js';

/**
 * The `stock_levels` rows matching `where`, locked `for update` on `em`'s transaction and read
 * under that lock.
 *
 * A write of several levels calls this before it writes any of them. The rows are taken ascending
 * by (product, variant with no variant first, warehouse): the order an order placement, a
 * cancellation's release and a stock synchronisation's completion take them in, so none of them
 * waits for a row another holds while holding one that other needs (issue #2899).
 */
export function lockStockLevels(em: EntityManager, where: FilterQuery<StockLevel>): Promise<StockLevel[]> {
  return em.find(StockLevel, where, {
    lockMode: LockMode.PESSIMISTIC_WRITE,
    orderBy: { productId: QueryOrder.ASC, variantId: QueryOrder.ASC_NULLS_FIRST, warehouseId: QueryOrder.ASC },
    refresh: true,
  });
}
