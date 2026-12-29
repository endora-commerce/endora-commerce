import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Issue #3841 — which allocations a sent order leaves to a stock synchronisation, rather than
 * taking their pieces off the stock itself. **The one statement of the rule**, kept in one place
 * so that it can be changed in one place.
 *
 * An allocation is left to the run when its order has a `synced` external reference from a
 * source system that has completed a full stock synchronisation of **that allocation's
 * warehouse**. That system's figure for the warehouse already accounts for the order, and its
 * next run releases the allocation (`specs/219-erp-stock-sync/` FR-016).
 *
 * The rule is per warehouse because a run releases the allocations of its own warehouse only. An
 * order an ERP confirmed with an allocation in a warehouse no run of that ERP covers would
 * otherwise stay reserved for good — the defect this issue removes.
 */
export function isLeftToStockRun(
  warehouseId: string,
  syncedSystems: readonly string[],
  sources: StockSyncSources,
): boolean {
  return syncedSystems.some((system) => sources.has(sourceKey(system, warehouseId)));
}

/** The `(source system, warehouse)` pairs in `stock_sync_sources`, as keys. */
export type StockSyncSources = ReadonlySet<string>;

export const sourceKey = (system: string, warehouseId: string): string => `${system}\u0000${warehouseId.toLowerCase()}`;

/** The registered pairs among `systems` × `warehouseIds`: one read, nothing when either is empty. */
export async function readStockSyncSources(
  em: EntityManager,
  systems: readonly string[],
  warehouseIds: readonly string[],
): Promise<StockSyncSources> {
  if (systems.length === 0 || warehouseIds.length === 0) return new Set();
  const rows = (await em.execute(
    `select "source_system", "warehouse_id" from "stock_sync_sources"
      where "source_system" in (select jsonb_array_elements_text(?::jsonb))
        and "warehouse_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
    [JSON.stringify([...new Set(systems)]), JSON.stringify([...new Set(warehouseIds)])],
  )) as Array<{ source_system: string; warehouse_id: string }>;
  return new Set(rows.map((row) => sourceKey(row.source_system, row.warehouse_id)));
}

/**
 * Record that `sourceSystem` completed a run of `warehouseId`, on the completion's transaction.
 * Upserted, so the first completion is kept and the last one moves.
 */
export async function recordStockSyncSource(
  em: EntityManager,
  sourceSystem: string,
  warehouseId: string,
  completedAt: Date,
): Promise<void> {
  await em.execute(
    `insert into "stock_sync_sources" ("source_system", "warehouse_id", "first_completed_at", "last_completed_at")
     values (?, ?, ?, ?)
     on conflict ("source_system", "warehouse_id")
     do update set "last_completed_at" = greatest("stock_sync_sources"."last_completed_at", excluded."last_completed_at")`,
    [sourceSystem, warehouseId, completedAt, completedAt],
  );
}
