import { describe, expect, it, vi } from 'vitest';
import { parseCsv } from '@endora-commerce/contracts';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: () => true } };
});

const { ImportExportService } = await import('./import-export-service.js');
type Ports = ConstructorParameters<typeof ImportExportService>[0];

/**
 * The export centre's files are opened in spreadsheets: a cell the spreadsheet would read as a
 * formula is written with a leading apostrophe, and the import of the same file reads it back
 * as it was stored, so a file exported and imported unchanged changes nothing.
 */

const CATEGORY = {
  id: '00000000-0000-4000-8000-000000000001',
  slug: 'tools',
  parentCategoryId: null,
  sortOrder: 0,
  name: { 'en-US': '=HYPERLINK("http://x","y")' },
  isActive: true,
};

function categoryPorts(imported: unknown[][] = []): Ports {
  return {
    catalogCategories: { listAll: async () => [CATEGORY] },
    // Feature 214 — the URL-key columns: no channel, so none.
    salesChannels: { listAll: async () => [] },
    catalogBulkImport: {
      exportCategoryUrlKeys: async () => [],
      importCategories: async (rows: unknown[]) => {
        imported.push(rows);
        return { imported: rows.length, errors: [] };
      },
    },
  } as unknown as Ports;
}

describe('export centre — cells a spreadsheet would read as a formula', () => {
  it('prefixes a category name starting with = with an apostrophe', async () => {
    const csv = await new ImportExportService(categoryPorts()).exportToCsv('categories');
    expect(parseCsv(csv)[1]).toEqual([CATEGORY.id, 'tools', '', '0', `'=HYPERLINK("http://x","y")`, 'true']);
  });

  it('imports the exported categories file unchanged as the names it was exported from', async () => {
    const imported: unknown[][] = [];
    const service = new ImportExportService(categoryPorts(imported));
    const csv = await service.exportToCsv('categories');
    const report = await service.importFromCsv('categories', csv);
    expect(report.errors).toEqual([]);
    expect(imported[0]).toEqual([
      { id: CATEGORY.id, slug: 'tools', parentSlug: null, sortOrder: 0, name: { 'en-US': '=HYPERLINK("http://x","y")' }, isActive: true },
    ]);
  });

  it('imports a stock SKU written with the apostrophe as the SKU itself', async () => {
    const imported: unknown[][] = [];
    const ports = {
      inventoryStockImport: {
        importStockLevels: async (rows: unknown[]) => {
          imported.push(rows);
          return { imported: rows.length, errors: [] };
        },
      },
    } as unknown as Ports;
    await new ImportExportService(ports).importFromCsv('stock', `product_sku,variant_id,on_hand\n'-SKU-1,,4\n`);
    expect(imported[0]).toEqual([{ productSku: '-SKU-1', variantId: null, onHand: 4 }]);
  });

  it('leaves the products file to its own grammar, which guards text cells and not values', async () => {
    const ports = {
      salesChannels: { listAll: async () => [] },
      catalogAttributes: { listAll: async () => [] },
      catalogProducts: {
        listAll: async () => [
          {
            id: '00000000-0000-4000-8000-000000000002',
            sku: '=SKU',
            slug: 'p',
            type: 'simple',
            status: 'active',
            visibility: 'visible',
            name: 'P',
            description: null,
            minOrderQuantity: -1,
            returnable: true,
          },
        ],
      },
      catalogBulkImport: { exportScopedValues: async () => ({ columns: [], values: {} }) },
    } as unknown as Ports;
    const csv = await new ImportExportService(ports).exportToCsv('products');
    const row = parseCsv(csv)[1]!;
    expect(row[1]).toBe(`'=SKU`);
    expect(row[8]).toBe('-1');
  });
});
