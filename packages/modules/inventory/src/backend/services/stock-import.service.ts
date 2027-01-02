import { randomUUID } from 'node:crypto';
import type {
  BulkImportReport,
  BulkImportRowError,
  CatalogProductReadPort,
  InventoryStockImportPort,
  StockLevelImportRow,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { EntityManager } from '@mikro-orm/postgresql';
import { StockLevel } from '../entities/stock-level.entity.js';
import { Warehouse } from '../entities/warehouse.entity.js';
import { DEFAULT_WAREHOUSE_ID } from '../entities/warehouse.entity.js';
import { importedProducts, type ImportedProduct, type ImportedQuantity, type StockImportNotifier } from './stock-import-notices.js';
import { lockStockLevels } from './stock-level-locks.js';
import { lockProductsForReading, perVariantProducts, productLockBucket, switchToPerVariant, withStableStockMode } from './stock-scope.js';
import { retireSwitchedProducts } from './retired-variants.js';

/**
 * Bulk import of stock levels (feature 075, D-74).
 *
 * The counterpart of `catalog`'s bulk import, and it exists for the same three
 * reasons: the write is a Command with its audit entry, validation runs before
 * anything is applied, and a product's rows are stored together or not at all.
 *
 * Two things came back to this module with it. The rows are `stock_levels`, and
 * `import_export` was writing them while declaring a dependency on `catalog` and
 * `auth` only — an edge no check in the tree could see, because this module
 * ships the migration and that one ships none. And the seeded warehouse was
 * addressed by a **copy** of the deterministic UUID this module exports, pasted
 * into a function body; a duplicated constant is a coupling `check:module-boundary`
 * is structurally unable to report, since it reads import specifiers.
 *
 * A row names its warehouse by code (issue #3792), and a row that names none
 * lands in the default warehouse, as every row did while the sheet had no
 * warehouse column. The warehouse-scoped importer is `CsvStockImporter`,
 * reached from this module's own admin route.
 *
 * Nothing is reported as stored that changes no stock (issue #3792): two rows
 * for the same level are both refused, because nobody can tell which one the
 * file means, and a row without a variant for a product that counts per variant
 * is refused, because the product's own quantity counts in no total.
 *
 * A row for a switched-off warehouse is accepted when it repeats the quantity
 * stored there, a missing one counting as 0, so an export read back passes;
 * any other quantity is refused. Such a row writes nothing.
 */
export class InventoryStockImportService implements InventoryStockImportPort {
  constructor(
    private readonly commandBus: CommandBus,
    /**
     * SKU → product id. A spreadsheet addresses a product the way an operator
     * does, so somebody has to ask `catalog`; doing it here is what lets the
     * rejected-row message ("unknown product_sku") be raised by the module that
     * knows the answer.
     */
    private readonly products: CatalogProductReadPort,
    /** Issue #3793 — for retiring the rows of deleted variants once a part that switched products committed. */
    private readonly emFactory: () => EntityManager,
    private readonly log?: Pick<PlatformLogger, 'error'>,
    /** Issue #3589 — one low-stock message for the call, and the customers who wait. */
    private readonly notifier?: Pick<StockImportNotifier, 'announce'>,
  ) {}

  /**
   * Stores every row it can and names the ones it cannot in `errors`: one bad line must not hold
   * up a shop's stock update (issue #3558).
   *
   * The products with a row for a variant may have to switch to stock per variant, which keeps their
   * order placements out until the transaction ends. They go in small transactions of their own, each
   * with all rows of its products, so a product is never switched without its quantities.
   *
   * When one of them fails, the run stops: what is stored stays, and every row that may not be is named
   * in `errors`: when the connection is lost during a commit, nobody can tell. A failure before
   * anything is known to be stored is thrown. Sending the same rows again is always safe:
   * a quantity is absolute, and one that is stored already changes nothing.
   */
  async importStockLevels(lines: readonly StockLevelImportRow[]): Promise<BulkImportReport> {
    if (lines.length === 0) return { imported: 0, errors: [] };

    // Outside the Command: resolving a SKU is a read of another module, and it
    // does not belong inside this module's transaction.
    const products = await this.products.findBySkus(lines.map((row) => row.productSku));
    const productBySku = new Map(products.map((product) => [product.sku, product.id]));

    // A variant id is taken from the file as it stands, and a quantity for a variant changes how
    // its product counts stock (issue #3558): an id that is not the product's is refused.
    const productsWithVariants = new Set(
      lines.flatMap((row) => (row.variantId && productBySku.has(row.productSku) ? [productBySku.get(row.productSku)!] : [])),
    );
    const variants =
      productsWithVariants.size === 0 ? [] : await this.products.listVariantsByProductIds([...productsWithVariants]);
    const productByVariant = new Map(variants.map((variant) => [variant.id, variant.parentProductId]));

    const errors: BulkImportRowError[] = [];
    const rowsByProduct = new Map<string, ResolvedRow[]>();
    for (const [index, row] of lines.entries()) {
      const productId = productBySku.get(row.productSku);
      const variantId = row.variantId?.toLowerCase() || null;
      if (productId === undefined) {
        errors.push({ index, reason: `unknown product_sku: ${row.productSku}` });
      } else if (variantId !== null && productByVariant.get(variantId) !== productId) {
        errors.push({ index, reason: `unknown variant_id for ${row.productSku}: ${row.variantId}` });
      } else {
        const resolved = { index, sku: row.productSku, productId, variantId, warehouseCode: row.warehouseCode || null, onHand: row.onHand };
        const known = rowsByProduct.get(productId);
        if (known) known.push(resolved);
        else rowsByProduct.set(productId, [resolved]);
      }
    }

    const operationId = randomUUID();
    const plain: ResolvedRow[] = [];
    const withVariants: string[] = [];
    for (const [productId, rows] of rowsByProduct) {
      if (rows.some((row) => row.variantId !== null)) withVariants.push(productId);
      else plain.push(...rows);
    }
    // Products that share a lock go together, so one transaction keeps few placements out.
    withVariants.sort((a, b) => productLockBucket(a) - productLockBucket(b));
    const parts = plain.length > 0 ? [plain] : [];
    for (let at = 0; at < withVariants.length; at += PRODUCTS_PER_SWITCH) {
      parts.push(withVariants.slice(at, at + PRODUCTS_PER_SWITCH).flatMap((id) => rowsByProduct.get(id)!));
    }

    const skuById = new Map(products.map((product) => [product.id, product.sku]));
    const switched: string[] = [];
    const changed: ImportedProduct[] = [];
    let imported = 0;
    for (const [at, rows] of parts.entries()) {
      let part: Awaited<ReturnType<ReturnType<typeof makeStockLevelsImportCommand>['run']>>['result'];
      try {
        part = await withStableStockMode(() => this.commandBus.run(makeStockLevelsImportCommand(rows, operationId)));
      } catch (err) {
        if (imported === 0) throw err;
        this.log?.error(
          { module: 'inventory', event: 'inventory.stock_import.broke_off', operationId, imported, err },
          'inventory: a stock import broke off after storing part of its rows; the caller is told which may not be stored',
        );
        errors.push(...parts.slice(at).flat().map((row) => ({ index: row.index, reason: STOCK_IMPORT_BROKE_OFF })));
        break;
      }
      imported += part.imported;
      errors.push(...part.errors);
      switched.push(...part.switched);
      changed.push(...part.changed);
      // Issue #3793 — committed: a deleted variant's reservation moved to a row of its own, which counts nowhere.
      await retireSwitchedProducts(this.emFactory, this.products, part.switched, this.log);
    }
    // Also after a run that broke off: for what it stored.
    await this.notifier?.announce(changed, products, operationId);
    return {
      imported,
      errors: errors.sort((a, b) => a.index - b.index),
      ...(switched.length > 0
        ? { warnings: switched.map((id) => ({ kind: 'stock_counted_per_variant' as const, sku: skuById.get(id)! })) }
        : {}),
    };
  }
}

/** The reason of a row that was not reached; `errors` may be cut at the HTTP edge, so each says what to do. */
export const STOCK_IMPORT_BROKE_OFF = 'may not be stored: the import broke off. Send the same rows again; those already stored do not change';

/** How many products with variant rows one transaction stores: about 30 ms of work beside running orders. */
const PRODUCTS_PER_SWITCH = 25;

/** One row of the call whose product and variant are known. */
interface ResolvedRow {
  index: number;
  /** As the file wrote it, for the reason of a refused row. */
  sku: string;
  productId: string;
  variantId: string | null;
  warehouseCode: string | null;
  onHand: number;
}

/** A row with the warehouse it names; `switchedOff` — that warehouse is switched off, so the row may only repeat its quantity. */
type PlacedRow = ResolvedRow & { warehouseId: string; switchedOff: boolean };

/** Stores `rows`, all of whose products are complete in them, in one transaction with one audit entry. */
function makeStockLevelsImportCommand(
  rows: readonly ResolvedRow[],
  operationId: string,
): Command<{ imported: number; errors: BulkImportRowError[]; switched: string[]; changed: ImportedProduct[] }> {
  return {
    action: 'inventory.stock_levels.import',
    objectType: 'stock_level',
    objectId: operationId,
    run: async ({ em }) => {
      const codes = [...new Set(rows.flatMap((row) => (row.warehouseCode === null ? [] : [row.warehouseCode])))];
      const warehouses = codes.length === 0 ? [] : await em.find(Warehouse, { code: { $in: codes } });
      const byCode = new Map(warehouses.map((warehouse) => [warehouse.code, warehouse]));

      const errors: BulkImportRowError[] = [];
      const placed: PlacedRow[] = [];
      for (const row of rows) {
        const warehouse = row.warehouseCode === null ? null : byCode.get(row.warehouseCode);
        if (warehouse === undefined) {
          errors.push({ index: row.index, code: 'unknown_warehouse', reason: `unknown warehouse_code: ${row.warehouseCode}` });
        } else {
          // A switched-off warehouse is compared below, under the lock of the rows it would write.
          placed.push({ ...row, warehouseId: warehouse?.id ?? DEFAULT_WAREHOUSE_ID, switchedOff: warehouse !== null && !warehouse.active });
        }
      }

      // Two rows for one level: neither is stored, since only the file's author knows which one counts.
      const rowsOfLevel = new Map<string, number>();
      for (const row of placed) {
        const key = levelKey(row.productId, row.variantId, row.warehouseId);
        rowsOfLevel.set(key, (rowsOfLevel.get(key) ?? 0) + 1);
      }
      const once = placed.filter((row) => {
        if (rowsOfLevel.get(levelKey(row.productId, row.variantId, row.warehouseId)) === 1) return true;
        errors.push(
          row.warehouseCode === null
            ? { index: row.index, code: 'repeated_stock_row_no_warehouse', reason: REPEATED_WITHOUT_WAREHOUSE }
            : { index: row.index, code: 'repeated_stock_row', reason: `another row sets the same stock in warehouse ${row.warehouseCode}` },
        );
        return false;
      });

      // A product with a variant row counts per variant once this runs; the others are asked under their lock.
      // A row for a switched-off warehouse writes nothing, so it switches no product.
      const withVariantRows = new Set(once.flatMap((row) => (row.variantId === null || row.switchedOff ? [] : [row.productId])));
      const plainProducts = [...new Set(once.flatMap((row) => (row.variantId === null && !withVariantRows.has(row.productId) ? [row.productId] : [])))];
      await lockProductsForReading(em, plainProducts);
      const perVariant = await perVariantProducts(em, plainProducts);
      const stored = once.filter((row) => {
        if (row.variantId !== null || (!withVariantRows.has(row.productId) && !perVariant.has(row.productId))) return true;
        errors.push({ index: row.index, code: 'stock_kept_per_variant', reason: `${row.sku} counts stock per variant: name the variant in variant_id` });
        return false;
      });
      if (stored.length === 0) return { result: { imported: 0, errors, switched: [], changed: [] }, skipAudit: true };

      const switched = await switchToPerVariant(
        em,
        stored.filter((row) => row.variantId !== null && !row.switchedOff).map((row) => row.productId),
      );
      // Locked in the shared order before the flush below updates them in whatever order it does.
      const levels = await lockStockLevels(em, {
        productId: { $in: [...new Set(stored.map((row) => row.productId))] },
        warehouseId: { $in: [...new Set(stored.map((row) => row.warehouseId))] },
      });
      const byKey = new Map(
        levels.map((level) => [levelKey(level.productId, level.variantId ?? null, level.warehouseId), level]),
      );

      const quantities: ImportedQuantity[] = [];
      const written: PlacedRow[] = [];
      let accepted = 0;
      let created = 0;
      for (const row of stored) {
        const { productId, variantId, warehouseId, onHand } = row;
        const existing = byKey.get(levelKey(productId, variantId, warehouseId));
        // Issue #3793 — the row of a variant deleted while the file waited counts nowhere: a
        // quantity put there would be stored and never sold.
        if (existing?.retiredAt) {
          errors.push({ index: row.index, reason: `unknown variant_id: ${variantId}` });
          continue;
        }
        if (row.switchedOff) {
          // Read under the row's lock: what the warehouse holds, a missing row holding 0.
          const holds = existing?.onHand ?? 0;
          if (holds === onHand) accepted += 1;
          else errors.push({ index: row.index, code: 'inactive_warehouse', reason: switchedOffReason(row.warehouseCode!, holds) });
          continue;
        }
        written.push(row);
        quantities.push({ productId, warehouseId, variantId, before: existing?.onHand ?? 0, after: onHand });
        if (existing) {
          existing.onHand = onHand;
          continue;
        }
        em.create(StockLevel, {
          productId,
          ...(variantId !== null ? { variantId } : {}),
          warehouseId,
          onHand,
        });
        created += 1;
      }
      await em.flush();

      const result = {
        imported: accepted + written.length,
        errors,
        switched: switched.map((product) => product.productId),
        changed: await importedProducts(em, quantities, switched),
      };
      // A file read back changes nothing, and an entry would record a change that was none.
      const unchanged = created === 0 && switched.length === 0 && quantities.every((quantity) => quantity.before === quantity.after);
      if (unchanged) return { result, skipAudit: true };
      return {
        result,
        after: {
          rows: written.length,
          ...(errors.length > 0 ? { rowsRefused: errors.length } : {}),
          warehouseIds: [...new Set(written.map((row) => row.warehouseId))],
          ...(switched.length > 0 ? { nowCountedPerVariant: switched } : {}),
        },
      };
    },
  };
}

/** The reason of a repeated row of a file that names no warehouse: what the file lacks. */
export const REPEATED_WITHOUT_WAREHOUSE =
  'another row sets the same stock, and the file has no warehouse_code column: add one naming each row\'s warehouse, or keep one row';

/** The reason of a row for a switched-off warehouse whose quantity is not the one stored there. */
function switchedOffReason(code: string, holds: number): string {
  return `warehouse ${code} is switched off and holds ${holds}: only that quantity is accepted`;
}

/** `(productId, variantId, warehouseId)` as one map key. */
function levelKey(productId: string, variantId: string | null, warehouseId: string): string {
  return `${productId}:${variantId ?? ''}:${warehouseId}`;
}
