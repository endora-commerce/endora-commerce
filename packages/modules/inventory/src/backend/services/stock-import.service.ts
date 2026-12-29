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
import { StockLevel } from '../entities/stock-level.entity.js';
import { Warehouse } from '../entities/warehouse.entity.js';
import { DEFAULT_WAREHOUSE_ID } from '../entities/warehouse.entity.js';
import { importedProducts, type ImportedProduct, type ImportedQuantity, type StockImportNotifier } from './stock-import-notices.js';
import { lockStockLevels } from './stock-level-locks.js';
import { productLockBucket, switchToPerVariant, withStableStockMode, type LiveVariantIds } from './stock-scope.js';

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
 * The row carries no warehouse, which is the pre-existing contract of the CSV
 * path rather than a simplification taken here: foundation 001's sheet has no
 * warehouse column, so every row lands in the default warehouse. The
 * warehouse-scoped importer is `CsvStockImporter`, reached from this module's
 * own admin route.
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
        const resolved = { index, productId, variantId, warehouseCode: row.warehouseCode || null, onHand: row.onHand };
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

    // The variants the rows were checked against: a switch then retires no row the file writes to.
    const liveVariantIds: LiveVariantIds = async () => productByVariant.keys();
    const skuById = new Map(products.map((product) => [product.id, product.sku]));
    const switched: string[] = [];
    const changed: ImportedProduct[] = [];
    let imported = 0;
    for (const [at, rows] of parts.entries()) {
      let part: Awaited<ReturnType<ReturnType<typeof makeStockLevelsImportCommand>['run']>>['result'];
      try {
        part = await withStableStockMode(() => this.commandBus.run(makeStockLevelsImportCommand(rows, operationId, liveVariantIds)));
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
  productId: string;
  variantId: string | null;
  warehouseCode: string | null;
  onHand: number;
}

/** Stores `rows`, all of whose products are complete in them, in one transaction with one audit entry. */
function makeStockLevelsImportCommand(
  rows: readonly ResolvedRow[],
  operationId: string,
  liveVariantIds: LiveVariantIds,
): Command<{ imported: number; errors: BulkImportRowError[]; switched: string[]; changed: ImportedProduct[] }> {
  return {
    action: 'inventory.stock_levels.import',
    objectType: 'stock_level',
    objectId: operationId,
    run: async ({ em }) => {
      const codes = [...new Set(rows.flatMap((row) => (row.warehouseCode === null ? [] : [row.warehouseCode])))];
      const warehouses = codes.length === 0 ? [] : await em.find(Warehouse, { code: { $in: codes } });
      const idByCode = new Map(warehouses.map((warehouse) => [warehouse.code, warehouse.id]));

      const errors: BulkImportRowError[] = [];
      const stored: Array<ResolvedRow & { warehouseId: string }> = [];
      for (const row of rows) {
        const warehouseId = row.warehouseCode === null ? DEFAULT_WAREHOUSE_ID : idByCode.get(row.warehouseCode);
        if (warehouseId === undefined) errors.push({ index: row.index, reason: `unknown warehouse_code: ${row.warehouseCode}` });
        else stored.push({ ...row, warehouseId });
      }
      if (stored.length === 0) return { result: { imported: 0, errors, switched: [], changed: [] }, skipAudit: true };

      const warehouseIds = [...new Set(stored.map((row) => row.warehouseId))];
      const switched = await switchToPerVariant(
        em,
        stored.filter((row) => row.variantId !== null).map((row) => row.productId),
        liveVariantIds,
      );
      // Locked in the shared order before the flush below updates them in whatever order it does.
      const levels = await lockStockLevels(em, {
        productId: { $in: [...new Set(stored.map((row) => row.productId))] },
        warehouseId: { $in: warehouseIds },
      });
      const byKey = new Map(
        levels.map((level) => [levelKey(level.productId, level.variantId ?? null, level.warehouseId), level]),
      );

      const quantities = new Map<string, ImportedQuantity>();
      let written = 0;
      for (const { index, productId, variantId, warehouseId, onHand } of stored) {
        const key = levelKey(productId, variantId, warehouseId);
        const existing = byKey.get(key);
        // Issue #3793 — the row of a variant deleted while the file waited counts nowhere: a
        // quantity put there would be stored and never sold.
        if (existing?.retiredAt) {
          errors.push({ index, reason: `unknown variant_id: ${variantId}` });
          continue;
        }
        written += 1;
        // A later row for the same level replaces an earlier one, so what was there before stays the first.
        quantities.set(key, { productId, variantId, before: quantities.get(key)?.before ?? existing?.onHand ?? 0, after: onHand });
        if (existing) {
          existing.onHand = onHand;
          continue;
        }
        const created = em.create(StockLevel, {
          productId,
          ...(variantId !== null ? { variantId } : {}),
          warehouseId,
          onHand,
        });
        // A second row for the same product and variant updates what the first
        // one created, rather than inserting a duplicate the partial-unique
        // index would refuse at flush.
        byKey.set(key, created);
      }
      await em.flush();

      return {
        result: {
          imported: written,
          errors,
          switched: switched.map((product) => product.productId),
          changed: await importedProducts(em, [...quantities.values()], switched),
        },
        after: {
          rows: written,
          ...(errors.length > 0 ? { rowsRefused: errors.length } : {}),
          warehouseIds,
          ...(switched.length > 0 ? { nowCountedPerVariant: switched } : {}),
        },
      };
    },
  };
}

/** `(productId, variantId, warehouseId)` as one map key. */
function levelKey(productId: string, variantId: string | null, warehouseId: string): string {
  return `${productId}:${variantId ?? ''}:${warehouseId}`;
}
