import { randomUUID } from 'node:crypto';
import type {
  CatalogProductReadPort,
  CatalogProductRecord,
  StockImportError,
  StockImportResult,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import {
  adjustedEvent,
  INVENTORY_ADJUSTED_EVENT,
  makeBulkImportStockLevelsCommand,
  type StockImportLine,
} from '../commands/stock-level.commands.js';
import type { StockImportNotifier } from './stock-import-notices.js';

export interface CsvImportInput {
  csv: string;
  warehouseId: string;
  dryRun?: boolean;
  /** Optional original filename — surfaces in the audit row summary. */
  fileName?: string | null;
}

/**
 * CSV stock importer (US7 / FR-031).
 *
 * Accepts a CSV with a `sku,onHand` header row and applies the on-hand
 * value for each product *into the chosen warehouse*. The format is:
 *
 *   sku,onHand
 *   PRD-001,42
 *   PRD-002,0
 *
 * Rows whose SKU does not resolve to a Product produce a
 * `product_not_found` error. Negative or non-integer onHand values
 * produce `invalid_quantity`. Malformed rows (wrong column count, no
 * comma) produce `malformed_row`. The function returns a summary for
 * the operator UI; the file itself is never persisted.
 *
 * Implementation note (research §R8): Node-native streaming + manual
 * row split keeps the dep graph minimal. The XLSX path lives in a
 * sibling file and uses `read-excel-file` (selected per T003).
 *
 * The file is parsed, and every SKU resolved, before anything is written. The
 * valid rows are then written as one `stock_level.bulk_import` Command (issue
 * #2474), on one transaction with the file's one audit entry: a row the store
 * refuses rolls back every row of the file. Until then each row committed on
 * its own, so the rows before a refused one stayed applied.
 */
export class CsvStockImporter {
  constructor(
    /**
     * `catalogProductReadPort`, owned by `catalog` (feature 075, Phase C). A
     * sheet addresses a product by SKU, so somebody has to ask `catalog`; the
     * `product_not_found` row error is raised from its answer.
     */
    private readonly catalogProducts: CatalogProductReadPort,
    /** Issue #2474 — the bus a file's writes run on, as one Command. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** `inventory.adjusted.v1`, dispatched per changed level once the file has committed. */
    private readonly eventBus?: Pick<EventBus, 'emit'>,
    /** Issue #3589 — one low-stock message for the file, and the customers who wait. */
    private readonly notifier?: Pick<StockImportNotifier, 'announce'>,
  ) {}

  async run(input: CsvImportInput): Promise<StockImportResult> {
    const lines = input.csv.split(/\r?\n/);
    const errors: StockImportError[] = [];
    let rowsRead = 0;
    let rowsApplied = 0;
    let rowsSkipped = 0;

    if (lines.length === 0) {
      return { rowsRead: 0, rowsApplied: 0, rowsSkipped: 0, errors };
    }

    const header = (lines[0] ?? '').split(',').map((c) => c.trim().toLowerCase());
    const skuIdx = header.indexOf('sku');
    const onHandIdx = header.indexOf('onhand');
    if (skuIdx === -1 || onHandIdx === -1) {
      return {
        rowsRead: 0,
        rowsApplied: 0,
        rowsSkipped: 0,
        errors: [
          {
            row: 1,
            sku: '',
            reason: 'malformed_row',
          },
        ],
      };
    }

    const dataLines = lines.slice(1).filter((l) => l.trim().length > 0);
    rowsRead = dataLines.length;
    const applied: StockImportLine[] = [];
    const products = new Map<string, CatalogProductRecord>();

    for (let i = 0; i < dataLines.length; i++) {
      const lineNo = i + 2;
      const cells = (dataLines[i] ?? '').split(',').map((c) => c.trim());
      if (cells.length < Math.max(skuIdx, onHandIdx) + 1) {
        errors.push({ row: lineNo, sku: '', reason: 'malformed_row' });
        rowsSkipped += 1;
        continue;
      }
      const sku = cells[skuIdx] ?? '';
      const onHandRaw = cells[onHandIdx] ?? '';
      const onHand = Number.parseInt(onHandRaw, 10);
      if (!Number.isFinite(onHand) || onHand < 0 || String(onHand) !== onHandRaw) {
        errors.push({ row: lineNo, sku, reason: 'invalid_quantity' });
        rowsSkipped += 1;
        continue;
      }

      const product = await this.catalogProducts.findBySku(sku);
      if (!product) {
        errors.push({ row: lineNo, sku, reason: 'product_not_found' });
        rowsSkipped += 1;
        continue;
      }

      applied.push({ productId: product.id, onHand });
      products.set(product.id, product);
      rowsApplied += 1;
    }

    // A dry run, and a file with no valid row, write nothing and record nothing.
    if (input.dryRun || applied.length === 0) {
      return { rowsRead, rowsApplied, rowsSkipped, errors };
    }

    // Feature 024 — a single summary entry per CSV import, never one per row.
    const importId = randomUUID();
    const { changes, products: changed } = await this.commandBus.run(
      makeBulkImportStockLevelsCommand(
        {
          warehouseId: input.warehouseId,
          fileName: input.fileName ?? null,
          lines: applied,
          rowsSkipped,
          rowsErrored: errors.length,
        },
        importId,
      ),
    );
    for (const change of changes) {
      this.eventBus?.emit(INVENTORY_ADJUSTED_EVENT, adjustedEvent(change, { importId }) as never);
    }
    await this.notifier?.announce(changed, [...products.values()], importId);

    return { rowsRead, rowsApplied, rowsSkipped, errors };
  }
}
