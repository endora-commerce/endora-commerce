import { randomUUID } from 'node:crypto';
import type {
  BulkImportReport,
  BulkImportRowError,
  CatalogProductReadPort,
  InventoryStockImportPort,
  StockLevelImportRow,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { StockLevel } from '../entities/stock-level.entity.js';
import { Warehouse } from '../entities/warehouse.entity.js';
import { DEFAULT_WAREHOUSE_ID } from '../entities/warehouse.entity.js';
import { lockStockLevels } from './stock-level-locks.js';
import { switchToPerVariant } from './stock-scope.js';

/**
 * Bulk import of stock levels (feature 075, D-74).
 *
 * The counterpart of `catalog`'s bulk import, and it exists for the same three
 * reasons: the write is one Command and one audit row, validation runs before
 * anything is applied, and the whole run is all-or-nothing.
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
  ) {}

  /**
   * Stores every row it can and names the ones it cannot in `errors`: one bad line must not hold
   * up a shop's stock update (issue #3558). What it stores is one transaction and one audit entry.
   */
  async importStockLevels(lines: readonly StockLevelImportRow[]): Promise<BulkImportReport> {
    if (lines.length === 0) return { imported: 0, errors: [] };

    // Outside the Command: resolving a SKU is a read of another module, and it
    // does not belong inside this module's transaction.
    const products = await this.products.findBySkus(lines.map((row) => row.productSku));
    const idBySku = new Map(products.map((product) => [product.sku, product.id]));

    // A variant id is taken from the file as it stands, and a quantity for a variant changes how
    // its product counts stock (issue #3558): an id that is not the product's is refused.
    const productsWithVariants = new Set(
      lines.flatMap((row) => (row.variantId && idBySku.has(row.productSku) ? [idBySku.get(row.productSku)!] : [])),
    );
    const variants =
      productsWithVariants.size === 0 ? [] : await this.products.listVariantsByProductIds([...productsWithVariants]);
    const productByVariant = new Map(variants.map((variant) => [variant.id, variant.parentProductId]));

    return this.commandBus.run<BulkImportReport>({
      action: 'inventory.stock_levels.import',
      objectType: 'stock_level',
      objectId: randomUUID(),
      run: async ({ em }) => {
        const warehouseCodes = [...new Set(lines.map((row) => row.warehouseCode).filter((code): code is string => !!code))];
        const warehouseIdByCode = new Map<string, string>();
        if (warehouseCodes.length > 0) {
          const warehouses = await em.find(Warehouse, { code: { $in: warehouseCodes } });
          for (const warehouse of warehouses) {
            warehouseIdByCode.set(warehouse.code, warehouse.id);
          }
        }

        const errors: BulkImportRowError[] = [];
        const rows: StockLevelImportRow[] = [];
        for (const [index, row] of lines.entries()) {
          if (!idBySku.has(row.productSku)) {
            errors.push({ index, reason: `unknown product_sku: ${row.productSku}` });
          } else if (row.variantId && productByVariant.get(row.variantId.toLowerCase()) !== idBySku.get(row.productSku)) {
            errors.push({ index, reason: `unknown variant_id for ${row.productSku}: ${row.variantId}` });
          } else if (row.warehouseCode && !warehouseIdByCode.has(row.warehouseCode)) {
            errors.push({ index, reason: `unknown warehouse_code: ${row.warehouseCode}` });
          } else {
            rows.push(row);
          }
        }
        if (rows.length === 0) return { result: { imported: 0, errors }, skipAudit: true };

        const productIds = [...new Set(rows.map((row) => idBySku.get(row.productSku)!))];
        const warehouseIds = [
          ...new Set(
            rows.map((row) =>
              row.warehouseCode ? warehouseIdByCode.get(row.warehouseCode)! : DEFAULT_WAREHOUSE_ID,
            ),
          ),
        ];
        const switched = await switchToPerVariant(
          em,
          rows.filter((row) => row.variantId).map((row) => idBySku.get(row.productSku)!),
        );
        // Locked in the shared order before the flush below updates them in whatever order it does.
        const levels = await lockStockLevels(em, {
          productId: { $in: productIds },
          warehouseId: { $in: warehouseIds },
        });
        const byKey = new Map(
          levels.map((level) => [
            levelKey(level.productId, level.variantId ?? null, level.warehouseId),
            level,
          ]),
        );

        for (const row of rows) {
          const productId = idBySku.get(row.productSku)!;
          const variantId = row.variantId?.toLowerCase() ?? null;
          const warehouseId = row.warehouseCode
            ? warehouseIdByCode.get(row.warehouseCode)!
            : DEFAULT_WAREHOUSE_ID;
          const existing = byKey.get(levelKey(productId, variantId, warehouseId));
          if (existing) {
            existing.onHand = row.onHand;
            continue;
          }
          const created = em.create(StockLevel, {
            productId,
            ...(variantId !== null ? { variantId } : {}),
            warehouseId,
            onHand: row.onHand,
          });
          // A second row for the same product and variant updates what the first
          // one created, rather than inserting a duplicate the partial-unique
          // index would refuse at flush.
          byKey.set(levelKey(productId, variantId, warehouseId), created);
        }
        await em.flush();

        const skuById = new Map(products.map((product) => [product.id, product.sku]));
        return {
          result: {
            imported: rows.length,
            errors,
            ...(switched.length > 0
              ? {
                  warnings: switched.map((product) => ({
                    kind: 'stock_counted_per_variant' as const,
                    sku: skuById.get(product.productId)!,
                  })),
                }
              : {}),
          },
          after: {
            rows: rows.length,
            ...(errors.length > 0 ? { rowsRefused: errors.length } : {}),
            warehouseIds,
            ...(switched.length > 0 ? { nowCountedPerVariant: switched } : {}),
          },
        };
      },
    });
  }
}

/** `(productId, variantId, warehouseId)` as one map key. */
function levelKey(productId: string, variantId: string | null, warehouseId: string): string {
  return `${productId}:${variantId ?? ''}:${warehouseId}`;
}
