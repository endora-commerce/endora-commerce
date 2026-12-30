import { readCsvCell, type BulkImportReport, type BulkImportRowError, type StockLevelImportRow } from '@endora-commerce/contracts';
import type { ImportExportAdapter, ImportExportPorts } from '../adapter.js';

/**
 * Stock levels import/export. Reservations are read-only — operators only
 * edit `on_hand`. The variant column is optional; an empty value addresses
 * the simple-product baseline level.
 *
 * Feature 075 / D-74 — this adapter used to write `inventory`'s `stock_levels`
 * while this module declared `catalog` and `auth` as its only dependencies, and
 * it addressed the seeded warehouse by a **copy** of `inventory`'s
 * deterministic UUID pasted into the function body. Both go with the write: the
 * rows belong to `inventory`, so `inventory` applies them, and the row a caller
 * passes names a SKU and a quantity because that is all a spreadsheet knows.
 *
 * Issue #3792 — the export names each row's warehouse by its code, the default
 * one included, so the file read back puts every quantity where it came from.
 * The import reads the column when the file has it; a file without it, written
 * before the column existed, keeps its meaning: every row in the default
 * warehouse. The column is therefore not in {@link importHeader}, which is what
 * a file must carry.
 */
export function stockAdapter(ports: ImportExportPorts): ImportExportAdapter {
  return {
    name: 'stock',
    owners: ['inventory', 'catalog'],
    exportPermission: 'inventory:read',
    importPermission: 'inventory:write',
    // Spec 202 (FR-085, owner ruling 2026-11-26) — a whole-catalogue file of product-keyed rows.
    refusedToNarrowedProductScopes: true,
    // Appended, so a reader of the earlier four columns by position still finds them.
    exportHeader: ['product_sku', 'variant_id', 'on_hand', 'reserved', 'warehouse_code'] as const,

    async exportRows(): Promise<string[][]> {
      // The SKU is `catalog`'s and the level is `inventory`'s, so the export is
      // two reads and a join here rather than one module knowing the other's
      // table. A level whose product does not resolve is dropped, exactly as it
      // was when the join was a `Map` over an entity query.
      const products = await ports.catalogProducts.listAll();
      if (products.length === 0) return [];
      const skuByProductId = new Map(products.map((p) => [p.id, p.sku]));
      const levels = await ports.inventoryStock.listStockForProducts([...skuByProductId.keys()]);
      // Every warehouse, a switched-off one too: its stock is stock, and the import says why it refuses it.
      const codeByWarehouseId = new Map((await ports.inventoryStock.listWarehouses()).map((w) => [w.id, w.code]));
      return levels
        // A row that does not count is left out (issue #3558): importing the file again would
        // otherwise give a variant its own quantity, and the product would count per variant.
        .filter((l) => l.counted !== false)
        .flatMap((l) => {
          const sku = skuByProductId.get(l.productId);
          const warehouseCode = codeByWarehouseId.get(l.warehouseId);
          if (!sku || warehouseCode === undefined) return [];
          return [[sku, l.variantId ?? '', String(l.onHand), String(l.reserved), warehouseCode]];
        });
    },

    importHeader: ['product_sku', 'variant_id', 'on_hand'] as const,

    async importRows(records, options): Promise<BulkImportReport> {
      const namesWarehouses = (options?.header ?? []).includes('warehouse_code');
      const errors: BulkImportRowError[] = [];
      const rows: StockLevelImportRow[] = [];
      /** The file's index of each row handed on. */
      const indexes: number[] = [];

      for (const [index, record] of records.entries()) {
        // The export prefixes an SKU a spreadsheet would read as a formula; the import drops it.
        const productSku = readCsvCell(record['product_sku']?.trim() ?? '');
        if (!productSku) {
          errors.push({ index, reason: 'product_sku is required' });
          continue;
        }

        const onHandRaw = record['on_hand']?.trim();
        const onHand = onHandRaw ? Number.parseInt(onHandRaw, 10) : NaN;
        if (Number.isNaN(onHand) || onHand < 0) {
          errors.push({ index, reason: `invalid on_hand: ${onHandRaw}` });
          continue;
        }

        const variantId = record['variant_id']?.trim() || null;
        // An empty cell names no warehouse: the default one, as in a file without the column.
        const warehouseCode = namesWarehouses ? readCsvCell(record['warehouse_code']?.trim() ?? '') : '';
        rows.push({ productSku, variantId, onHand, ...(warehouseCode ? { warehouseCode } : {}) });
        indexes.push(index);
      }

      // The rows that can be stored are; the others are reported (issue #3558).
      const report = await ports.inventoryStockImport.importStockLevels(rows);
      return {
        ...report,
        errors: [...errors, ...report.errors.map((error) => ({ ...error, index: indexes[error.index]! }))].sort(
          (a, b) => a.index - b.index,
        ),
      };
    },
  };
}
