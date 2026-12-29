import { describe, expect, it } from 'vitest';
import type { StockLevelImportRow } from '@endora-commerce/contracts';
import type { ImportExportPorts } from '../adapter.js';
import { stockAdapter } from './stock.adapter.js';

/**
 * Issue #3792 — the stock file names each row's warehouse, so a file read back puts every quantity
 * where it came from. A file without the column keeps its meaning: the default warehouse.
 */
const PRODUCT = '00000000-0000-4000-8000-000000000001';
const RED = '00000000-0000-4000-8000-00000000000a';
const MAIN = '00000000-0000-4000-8000-00000000000b';
const NORTH = '00000000-0000-4000-8000-00000000000c';

function ports(imported: StockLevelImportRow[][] = []): ImportExportPorts {
  return {
    catalogProducts: { listAll: async () => [{ id: PRODUCT, sku: 'SHIRT' }] },
    inventoryStock: {
      listStockForProducts: async () => [
        { productId: PRODUCT, variantId: RED, warehouseId: MAIN, onHand: 5, reserved: 0, counted: true },
        { productId: PRODUCT, variantId: RED, warehouseId: NORTH, onHand: 7, reserved: 1, counted: true },
      ],
      listWarehouses: async () => [
        { id: MAIN, code: 'MAIN', active: true },
        { id: NORTH, code: 'NORTH', active: false },
      ],
    },
    inventoryStockImport: {
      importStockLevels: async (rows: StockLevelImportRow[]) => {
        imported.push(rows);
        return { imported: rows.length, errors: [] };
      },
    },
  } as unknown as ImportExportPorts;
}

/** The records the service hands the adapter: one per data row, keyed by the header. */
const records = (header: readonly string[], rows: readonly (readonly string[])[]) =>
  rows.map((row) => Object.fromEntries(header.map((column, at) => [column, row[at] ?? ''])));

describe('the stock file names the warehouse of each row (issue #3792)', () => {
  it('exports the code of each row’s warehouse, a switched-off one included', async () => {
    const adapter = stockAdapter(ports());
    expect(adapter.exportHeader).toEqual(['product_sku', 'variant_id', 'on_hand', 'reserved', 'warehouse_code']);
    expect(await adapter.exportRows()).toEqual([
      ['SHIRT', RED, '5', '0', 'MAIN'],
      ['SHIRT', RED, '7', '1', 'NORTH'],
    ]);
  });

  it('hands each row of its own export on with the warehouse it came from', async () => {
    const imported: StockLevelImportRow[][] = [];
    const adapter = stockAdapter(ports(imported));
    const rows = await adapter.exportRows();
    await adapter.importRows!(records(adapter.exportHeader, rows), { header: adapter.exportHeader });
    expect(imported).toEqual([
      [
        { productSku: 'SHIRT', variantId: RED, onHand: 5, warehouseCode: 'MAIN' },
        { productSku: 'SHIRT', variantId: RED, onHand: 7, warehouseCode: 'NORTH' },
      ],
    ]);
  });

  it('names no warehouse for a file without the column, nor for an empty cell, nor drops a spreadsheet guard', async () => {
    const imported: StockLevelImportRow[][] = [];
    const adapter = stockAdapter(ports(imported));
    const plain = ['product_sku', 'variant_id', 'on_hand'];
    await adapter.importRows!(records(plain, [['SHIRT', '', '4']]), { header: plain });
    const named = [...plain, 'warehouse_code'];
    await adapter.importRows!(records(named, [['SHIRT', '', '4', ''], ['SHIRT', RED, '2', "'=MAIN"]]), { header: named });
    expect(imported).toEqual([
      [{ productSku: 'SHIRT', variantId: null, onHand: 4 }],
      [
        { productSku: 'SHIRT', variantId: null, onHand: 4 },
        { productSku: 'SHIRT', variantId: RED, onHand: 2, warehouseCode: '=MAIN' },
      ],
    ]);
  });

  it('still requires only the three columns it always did', () => {
    expect(stockAdapter(ports()).importHeader).toEqual(['product_sku', 'variant_id', 'on_hand']);
  });
});
