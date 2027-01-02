import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { importedProducts, type ImportedProduct } from '../services/stock-import-notices.js';
import { StockLevel } from '../entities/stock-level.entity.js';
import { Warehouse } from '../entities/warehouse.entity.js';
import { lockStockLevels } from '../services/stock-level-locks.js';
import { lockProductsForReading, lockProductsForSwitch, productStockMode, perVariantProducts, switchToPerVariant, onHandByWarehouse, sumOnHand, type ProductStockMode, type WarehouseOnHand } from '../services/stock-scope.js';

/**
 * The stock level Commands (issue #2474, Constitution XIII):
 * `stock_level.adjust`, run by `PUT /api/v1/admin/inventory/levels`, the
 * legacy `PUT /api/v1/admin/inventory` and the assistant's
 * `inventory.set_stock_level`; and `stock_level.bulk_import`, run by
 * `POST /api/v1/admin/inventory/import`. The Command Bus records each write's
 * one audit entry, with the actor it derives from the request, in the write's
 * own transaction.
 *
 * The action names, the objects and the recorded state are the ones written by
 * hand before. A `StockLevel` is `@GlobalEntity`, so its entry may carry values
 * (`specs/conventions/audit-state.md` §5).
 *
 * Neither Command is reversible, and neither has to be: a Command is not an
 * undo. An on-hand count is not a value an undo may restore — between the write
 * and an undo, orders reserve and release stock — and nothing reverts from an
 * audit entry (`audit-state.md` §4).
 */
export const STOCK_LEVEL_ADJUST_ACTION = 'stock_level.adjust';
export const STOCK_LEVEL_BULK_IMPORT_ACTION = 'stock_level.bulk_import';
export const INVENTORY_ADJUSTED_EVENT = 'inventory.adjusted.v1';

/** One on-hand change, as `inventory.adjusted.v1` carries it. */
export interface StockLevelChange {
  productId: string;
  warehouseId: string;
  variantId: string | null;
  before: number;
  after: number;
  /**
   * What counted for the whole product before (issue #3558), on a write whose total changes by more
   * than this row: the one that made the product count per variant, and each variant of a stock
   * synchronisation, where it is what counted when the changes before it had been applied.
   */
  cumulativeBefore?: number;
  /**
   * What counted in each warehouse before (issue #4013), on a write that may change more than this
   * row: the one that made the product count per variant, and a consumption of several rows.
   */
  warehousesBefore?: readonly WarehouseOnHand[];
}

/**
 * The `inventory.adjusted.v1` payload for one change. `syncId` is present only on a change a stock
 * synchronisation made, and `importId` on one a stock file made: each names the run, which reports
 * its low-stock products together.
 */
export function adjustedEvent(
  change: StockLevelChange,
  run: { syncId?: string; importId?: string } = {},
): StockLevelChange & { eventId: string; occurredAt: string; syncId?: string; importId?: string } {
  return { eventId: randomUUID(), occurredAt: new Date().toISOString(), ...change, ...run };
}

/** Sets one level's on-hand on `em`, creating the row when there is none; answers the count it replaced. */
async function writeOnHand(
  em: EntityManager,
  target: { productId: string; warehouseId: string; variantId: string | null },
  onHand: number,
): Promise<number> {
  let row = await em.findOne(StockLevel, {
    productId: target.productId,
    warehouseId: target.warehouseId,
    variantId: target.variantId,
  });
  // Issue #3793 — the row of a deleted variant counts nowhere, so a quantity put there would be
  // stored and never sold. The variant was deleted while the write waited for its lock.
  if (row?.retiredAt) throw new HttpError(422, 'VALIDATION_FAILED', 'The product has no such variant.');
  const before = row?.onHand ?? 0;
  if (row) {
    row.onHand = onHand;
  } else {
    row = em.create(StockLevel, {
      productId: target.productId,
      warehouseId: target.warehouseId,
      ...(target.variantId ? { variantId: target.variantId } : {}),
      onHand,
    });
  }
  await em.persist(row).flush();
  return before;
}

/** What a product that has just been switched to stock per variant had in each warehouse until then. */
async function sharedRows(em: EntityManager, productId: string): Promise<WarehouseOnHand[]> {
  return (await onHandByWarehouse(em, [productId], 'shared')).get(productId) ?? [];
}

export interface StockLevelAdjustValues {
  productId: string;
  /** The product's SKU, read from `catalog` before the Command; the entry keeps it readable after a rename. */
  productSku: string;
  warehouseId: string;
  variantId: string | null;
  onHand: number;
  /** How the caller saw the product count its stock; refused with 409 when that changed (issue #3558). */
  expectedStockMode?: ProductStockMode;
}

/** `409 STOCK_MODE_CHANGED` (issue #3558). */
function stockModeChanged(stockMode: ProductStockMode): HttpError {
  return new HttpError(409, ERROR_CODES.STOCK_MODE_CHANGED, `The stock of this product is ${stockMode === 'shared' ? 'shared by its variants' : 'counted per variant'} by now. Nothing was changed.`, { stockMode });
}

/**
 * `stock_level.adjust` — sets one (product, warehouse, variant) on-hand count.
 * An unknown warehouse is refused (404), and a set to the count already stored
 * records no entry and dispatches no event ("no write ⇒ no audit row"). A
 * change dispatches `inventory.adjusted.v1` once, on the commit, for the
 * restock fan-out (US6) and the low-stock crossing alert (US4).
 *
 * The first quantity written for a variant, 0 included, makes the product count
 * stock per variant (issue #3558). That is a change of its own: it is recorded
 * even when the count stays 0, with the reservations it moved, and announced, because the product's
 * total changes with it. Run it inside `withStableStockMode`.
 */
export function makeAdjustStockLevelCommand(values: StockLevelAdjustValues): Command<StockLevelChange> {
  return {
    action: STOCK_LEVEL_ADJUST_ACTION,
    objectType: 'stock_level',
    objectId: `${values.productId}:${values.warehouseId}`,
    run: async ({ em }) => {
      const warehouse = await em.findOne(Warehouse, { id: values.warehouseId });
      if (!warehouse) throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');
      if (values.expectedStockMode !== undefined) {
        // Asked under the lock the write below holds, so the answer is still true when it writes. A
        // write that is expected to switch the product takes the lock the switch needs at once.
        if (values.variantId && values.expectedStockMode === 'shared') await lockProductsForSwitch(em, [values.productId]);
        else await lockProductsForReading(em, [values.productId]);
        const stockMode = await productStockMode(em, values.productId);
        if (stockMode !== values.expectedStockMode) throw stockModeChanged(stockMode);
      }
      const [switched] = values.variantId ? await switchToPerVariant(em, [values.productId]) : [];
      const before = await writeOnHand(em, values, values.onHand);
      const result: StockLevelChange = {
        productId: values.productId,
        warehouseId: values.warehouseId,
        variantId: values.variantId,
        before,
        after: values.onHand,
        ...(switched ? { cumulativeBefore: switched.countedBefore, warehousesBefore: await sharedRows(em, values.productId) } : {}),
      };
      if (before === values.onHand && !switched) return { result, skipAudit: true };
      return {
        result,
        before: { onHand: before, ...(switched ? { countedPerVariant: false } : {}) },
        // The SKU and the warehouse code keep the entry readable after either is renamed.
        after: {
          productId: values.productId,
          productSku: values.productSku,
          warehouseId: values.warehouseId,
          warehouseCode: warehouse.code,
          onHand: values.onHand,
          delta: values.onHand - before,
          ...(values.variantId ? { variantId: values.variantId } : {}),
          ...(switched ? { countedPerVariant: true, movedAllocationIds: switched.movedAllocationIds } : {}),
        },
      };
    },
    event: (result) =>
      result.before === result.after && result.cumulativeBefore === undefined
        ? undefined
        : { eventName: INVENTORY_ADJUSTED_EVENT, payload: adjustedEvent(result) },
  };
}

export const STOCK_LEVEL_SHARE_ACTION = 'stock_level.share_product_stock';
export const PRODUCT_STOCK_SHARED_EVENT = 'inventory.product_stock_shared.v1';

export interface ShareProductStockResult {
  /** False when the variants shared the product's stock already; nothing was changed. */
  changed: boolean;
  productId: string;
  /** Warehouses that held stock rows of the product and were left out of `levels`, so they now count 0. */
  zeroedWarehouses: Array<{ id: string; code: string; name: string }>;
  /** What the variants had together, for the low-stock check, and in each warehouse. */
  cumulativeBefore: number;
  warehousesBefore: readonly WarehouseOnHand[];
}

/**
 * `stock_level.share_product_stock` — an operator returns a product to shared stock: its own
 * quantity serves every variant again (issue #3558).
 *
 * `levels` is what the product has now, given by the operator. The quantity stored on the product
 * counted nowhere while its variants had their own and may be long out of date, so it is never put
 * back on sale by itself: a warehouse that `levels` leaves out gets 0.
 *
 * The variants' quantities are set to 0 and kept in the audit entry. Left in place they would come
 * back, out of date, the next time somebody writes a quantity for one variant. Open reservations
 * stay where they are: with shared stock, what is reserved on any row of the product is taken off
 * the product's quantity.
 */
export function makeShareProductStockCommand(values: {
  productId: string;
  productSku: string;
  levels: ReadonlyArray<{ warehouseId: string; onHand: number }>;
}): Command<ShareProductStockResult> {
  return {
    action: STOCK_LEVEL_SHARE_ACTION,
    objectType: 'stock_level',
    objectId: values.productId,
    run: async ({ em }) => {
      const { productId } = values;
      await lockProductsForSwitch(em, [productId]);
      if (!(await perVariantProducts(em, [productId])).has(productId)) {
        return { result: { changed: false, productId, zeroedWarehouses: [], cumulativeBefore: 0, warehousesBefore: [] }, skipAudit: true };
      }
      const given = new Map(values.levels.map((level) => [level.warehouseId.toLowerCase(), level.onHand]));
      const known = await em.find(Warehouse, { id: { $in: [...given.keys()] } });
      if (known.length < given.size) throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');
      const levels = await lockStockLevels(em, { productId });
      const warehousesBefore = (await onHandByWarehouse(em, [productId])).get(productId) ?? [];
      const recorded = (): Array<Record<string, unknown>> =>
        levels.map((level) => ({ variantId: level.variantId ?? null, warehouseId: level.warehouseId, onHand: level.onHand, reserved: level.reserved }));
      const before = recorded();
      for (const level of levels) level.onHand = level.variantId ? 0 : (given.get(level.warehouseId) ?? 0);
      const leftOut = [...new Set(levels.map((level) => level.warehouseId))].filter((id) => !given.has(id));
      const zeroedWarehouses = (
        await em.find(Warehouse, { id: { $in: leftOut } }, { orderBy: { code: 'asc' } })
      ).map(({ id, code, name }) => ({ id, code, name }));
      const opened = new Set(levels.filter((level) => !level.variantId).map((level) => level.warehouseId));
      for (const [warehouseId, onHand] of given) {
        if (opened.has(warehouseId)) continue;
        const level = em.create(StockLevel, { productId, warehouseId, onHand });
        em.persist(level);
        levels.push(level);
      }
      await em.flush();
      await em.execute('delete from inventory_per_variant_products where product_id = ?', [productId]);
      return {
        result: { changed: true, productId, zeroedWarehouses, cumulativeBefore: sumOnHand(warehousesBefore), warehousesBefore },
        before: { countedPerVariant: true, levels: before },
        after: { productId, productSku: values.productSku, countedPerVariant: false, levels: recorded() },
      };
    },
    event: (result) =>
      result.changed
        ? {
            eventName: PRODUCT_STOCK_SHARED_EVENT,
            payload: {
              eventId: randomUUID(),
              occurredAt: new Date().toISOString(),
              productId: result.productId,
              cumulativeBefore: result.cumulativeBefore,
              warehousesBefore: result.warehousesBefore,
            },
          }
        : undefined,
  };
}

export const STOCK_LEVEL_SPLIT_ACTION = 'stock_level.split_product_stock';
export const PRODUCT_STOCK_SPLIT_EVENT = 'inventory.product_stock_split.v1';

export interface SplitProductStockResult {
  productId: string;
  /** Warehouses with stock of the product for which `levels` names no variant, so they now count 0. */
  zeroedWarehouses: Array<{ id: string; code: string; name: string }>;
  /** What the product had, for the low-stock check, and in each warehouse. */
  cumulativeBefore: number;
  warehousesBefore: readonly WarehouseOnHand[];
}

/**
 * `stock_level.split_product_stock` — the counterpart of {@link makeShareProductStockCommand}: an
 * operator gives every variant its quantity, and from then on each has its own stock (issue #3558).
 *
 * In one transaction, because a product counts per variant from the first quantity on: written one
 * by one, every variant not yet written would be sold out meanwhile. The caller has seen to it that
 * `levels` names every variant. A variant's row that is not named gets 0, whatever it held before.
 */
export function makeSplitProductStockCommand(values: {
  productId: string;
  productSku: string;
  levels: ReadonlyArray<{ variantId: string; warehouseId: string; onHand: number }>;
  /** The variants the product has now. Asked under its lock: `levels` has to name exactly these. */
  variantIds: () => Promise<readonly string[]>;
}): Command<SplitProductStockResult> {
  return {
    action: STOCK_LEVEL_SPLIT_ACTION,
    objectType: 'stock_level',
    objectId: values.productId,
    run: async ({ em }) => {
      const { productId } = values;
      const wanted = new Map(values.levels.map((level) => [`${level.variantId}:${level.warehouseId}`.toLowerCase(), level]));
      const warehouseIds = [...new Set(values.levels.map((level) => level.warehouseId.toLowerCase()))];
      if ((await em.count(Warehouse, { id: { $in: warehouseIds } })) < warehouseIds.length) {
        throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');
      }
      await lockProductsForSwitch(em, [productId]);
      const variantIds = new Set(await values.variantIds());
      const named = new Set(values.levels.map((level) => level.variantId.toLowerCase()));
      if (named.size !== variantIds.size || [...named].some((id) => !variantIds.has(id))) {
        throw new HttpError(409, ERROR_CODES.STOCK_VARIANTS_CHANGED, 'A variant of this product was created or deleted meanwhile. Nothing was changed.');
      }
      const [switched] = await switchToPerVariant(em, [productId]);
      if (!switched) throw stockModeChanged('per_variant');
      const levels = await lockStockLevels(em, { productId });
      const recorded = (): Array<Record<string, unknown>> =>
        levels.map((level) => ({ variantId: level.variantId ?? null, warehouseId: level.warehouseId, onHand: level.onHand, reserved: level.reserved }));
      const before = recorded();
      for (const level of levels) {
        if (!level.variantId) continue;
        const key = `${level.variantId}:${level.warehouseId}`;
        level.onHand = wanted.get(key)?.onHand ?? 0;
        wanted.delete(key);
      }
      for (const { variantId, warehouseId, onHand } of wanted.values()) {
        const level = em.create(StockLevel, { productId, variantId: variantId.toLowerCase(), warehouseId: warehouseId.toLowerCase(), onHand });
        em.persist(level);
        levels.push(level);
      }
      await em.flush();
      const leftOut = levels
        .filter((level) => !level.variantId && level.onHand > 0 && !warehouseIds.includes(level.warehouseId))
        .map((level) => level.warehouseId);
      const zeroedWarehouses = (
        await em.find(Warehouse, { id: { $in: leftOut } }, { orderBy: { code: 'asc' } })
      ).map(({ id, code, name }) => ({ id, code, name }));
      return {
        result: { productId, zeroedWarehouses, cumulativeBefore: switched.countedBefore, warehousesBefore: await sharedRows(em, productId) },
        before: { countedPerVariant: false, levels: before },
        after: {
          productId,
          productSku: values.productSku,
          countedPerVariant: true,
          levels: recorded(),
          movedAllocationIds: switched.movedAllocationIds,
        },
      };
    },
    event: ({ productId, cumulativeBefore, warehousesBefore }) => ({
      eventName: PRODUCT_STOCK_SPLIT_EVENT,
      payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), productId, cumulativeBefore, warehousesBefore },
    }),
  };
}

/** One parsed, validated row of a stock file: a product already resolved from its SKU. */
export interface StockImportLine {
  productId: string;
  onHand: number;
}

export interface StockLevelBulkImportValues {
  warehouseId: string;
  fileName: string | null;
  lines: readonly StockImportLine[];
  /** Rows the parse left out, and the errors it reported — recorded on the entry as before. */
  rowsSkipped: number;
  rowsErrored: number;
}

/**
 * `stock_level.bulk_import` — applies the valid rows of one stock file into one
 * warehouse, on one transaction, and records one summary entry for the file
 * (feature 024: never one per row). A row the store refuses rolls back every
 * row of the file. Answers each level that changed, for the caller to dispatch
 * `inventory.adjusted.v1` once the file has committed, and what the file changed
 * of each product (issue #3589).
 *
 * A file writes the product's own row, which counts in no total once the
 * product counts stock per variant (issue #3792). Such a product's lines are
 * not written: their product ids come back in `perVariant`, read under the
 * products' lock so that the answer holds until the file commits.
 *
 * @param operationId the id the entry is recorded against: an import has no
 *   row of its own, so it is a fresh id per file, as before.
 */
export function makeBulkImportStockLevelsCommand(
  values: StockLevelBulkImportValues,
  operationId: string,
): Command<{ changes: StockLevelChange[]; products: ImportedProduct[]; perVariant: string[] }> {
  return {
    action: STOCK_LEVEL_BULK_IMPORT_ACTION,
    objectType: 'bulk_operation',
    objectId: operationId,
    run: async ({ em }) => {
      const changes: StockLevelChange[] = [];
      const productIds = [...new Set(values.lines.map((line) => line.productId))];
      await lockProductsForReading(em, productIds);
      const perVariant = await perVariantProducts(em, productIds);
      const lines = values.lines.filter((line) => !perVariant.has(line.productId));
      // Every row first, in the shared order: the lines below write in the file's order.
      await lockStockLevels(em, {
        productId: { $in: [...new Set(lines.map((line) => line.productId))] },
        variantId: null,
        warehouseId: values.warehouseId,
      });
      for (const line of lines) {
        const target = { productId: line.productId, warehouseId: values.warehouseId, variantId: null };
        const before = await writeOnHand(em, target, line.onHand);
        if (before !== line.onHand) changes.push({ ...target, before, after: line.onHand });
      }
      const warehouse = await em.findOne(Warehouse, { id: values.warehouseId });
      return {
        result: { changes, products: await importedProducts(em, changes), perVariant: [...perVariant] },
        before: null,
        after: {
          warehouseId: values.warehouseId,
          warehouseCode: warehouse?.code ?? null,
          fileName: values.fileName,
          rowsProcessed: lines.length,
          rowsSkipped: values.rowsSkipped + values.lines.length - lines.length,
          rowsErrored: values.rowsErrored + values.lines.length - lines.length,
        },
      };
    },
  };
}
