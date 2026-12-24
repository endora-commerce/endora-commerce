import { describe, expect, it, vi } from 'vitest';
import { importExportImportReportSchema } from '@endora-commerce/contracts';

const present = new Set<string>();

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: (id: string) => present.has(id) } };
});

const { ImportExportService } = await import('./import-export-service.js');
type Ports = ConstructorParameters<typeof ImportExportService>[0];

const ALL_OWNERS = ['catalog', 'inventory', 'orders', 'customer_accounts', 'organizations'];

function service(): InstanceType<typeof ImportExportService> {
  // The adapters only touch their ports when exporting or importing, which no
  // test below does.
  return new ImportExportService({} as Ports);
}

function holding(...codes: string[]): (code: string) => Promise<boolean> {
  return async (code) => codes.includes(code);
}

describe('ImportExportService — per-entity permissions', () => {
  it('gates every entity on the code its owning module enforces over the same rows', () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    const s = service();
    expect(
      Object.fromEntries(
        ['products', 'categories', 'stock', 'customers', 'orders'].map((entity) => [
          entity,
          { export: s.exportPermissionFor(entity), import: s.importPermissionFor(entity) },
        ]),
      ),
    ).toEqual({
      products: { export: 'catalog:read', import: 'catalog:write' },
      categories: { export: 'catalog:read', import: 'catalog:write' },
      stock: { export: 'inventory:read', import: 'inventory:write' },
      // Export-only entities answer their read code for an import too, so a
      // caller who may not read the rows is refused before the 405.
      customers: { export: 'customers:read', import: 'customers:read' },
      orders: { export: 'orders:read', import: 'orders:read' },
    });
  });

  it('names no code for an entity this deployment does not offer', () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    present.delete('orders');
    const s = service();
    expect(s.exportPermissionFor('orders')).toBeUndefined();
    expect(s.importPermissionFor('orders')).toBeUndefined();
    expect(s.exportPermissionFor('nonexistent')).toBeUndefined();
  });

  it('offers a catalogue-only caller the catalogue entities and nothing else', async () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    const entities = await service().listEntities(holding('catalog:read', 'catalog:write'));
    expect(entities.map((e) => [e.name, e.canExport, e.canImport])).toEqual([
      ['products', true, true],
      ['categories', true, true],
    ]);
  });

  it('marks a supported import the caller may not run as not permitted, keeping its header', async () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    const entities = await service().listEntities(holding('inventory:read'));
    expect(entities).toEqual([
      {
        name: 'stock',
        exportHeader: ['product_sku', 'variant_id', 'on_hand', 'reserved'],
        importHeader: ['product_sku', 'variant_id', 'on_hand'],
        canExport: true,
        canImport: false,
      },
    ]);
  });

  it('offers an export-only entity with no import, whatever the caller holds', async () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    const entities = await service().listEntities(holding('customers:read', 'orders:read'));
    expect(entities.map((e) => [e.name, e.canExport, e.canImport, e.importHeader])).toEqual([
      ['customers', true, false, null],
      ['orders', true, false, null],
    ]);
  });

  it('lists nothing for a caller holding none of the codes', async () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    expect(await service().listEntities(holding('settings:read'))).toEqual([]);
  });

  it('collects the union of every adapter code, present or not', () => {
    present.clear();
    expect(service().permissionCodes()).toEqual([
      'catalog:read',
      'catalog:write',
      'customers:read',
      'filter_landing_pages:read',
      'filter_landing_pages:write',
      'inventory:read',
      'inventory:write',
      'orders:read',
      'product_reviews:import',
      'product_reviews:read',
      'url_redirects:read',
      'url_redirects:write',
    ]);
  });
});

/**
 * Spec 216 (`contracts/ports.md` §5; T030) — the products import's own warnings reach the centre's
 * report unchanged in kind, the displayed-length positions as spreadsheet rows (index + 2, in one
 * place, as every other position), and the response validates against
 * `importExportImportReportSchema`.
 */
describe('ImportExportService — the products report warnings (216)', () => {
  const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
  const productPorts = (): Ports =>
    ({
      salesChannels: { listAll: async () => [{ id: CHANNEL, code: 'pl_retail', languages: ['pl-PL'], defaultLanguage: 'pl-PL' }] },
      catalogAttributes: { listAll: async () => [] },
      catalogProducts: { findBySkus: async () => [] },
      catalogBulkImport: {
        importProducts: async (rows: readonly unknown[]) => ({
          imported: rows.length,
          errors: [],
          fieldErrors: [{ index: 1, column: 'seo:title', code: 'too_long' }],
        }),
      },
    }) as unknown as Ports;
  const profile = (allowSeoColumns: boolean) => async () => ({
    id: '00000000-0000-4000-8000-0000000000f1',
    name: 'p',
    entity: 'products' as const,
    sourceLanguageForGlobal: null,
    localeMapping: [],
    allowSeoColumns,
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:00:00.000Z',
  });

  it('passes seo_columns_ignored through and validates against the schema', async () => {
    present.clear();
    for (const owner of [...ALL_OWNERS, 'seo']) present.add(owner);
    const report = await service2(productPorts()).importFromCsv('products', 'sku,seo:title,seo:title@pl_retail/pl-PL\nA,x,\nB,y,z\n', {
      profileId: '00000000-0000-4000-8000-0000000000f1',
      loadProfile: profile(false),
    });
    expect(report.warnings).toEqual([
      { kind: 'seo_columns_ignored', columns: ['seo:title', 'seo:title@pl_retail/pl-PL'], cells: 3, profileSetting: 'allowSeoColumns' },
    ]);
    expect(importExportImportReportSchema.safeParse(report).success).toBe(true);
  });

  it('turns seo_display_length positions into spreadsheet rows and validates against the schema', async () => {
    present.clear();
    for (const owner of [...ALL_OWNERS, 'seo']) present.add(owner);
    const long = 'x'.repeat(61);
    const report = await service2(productPorts()).importFromCsv('products', `sku,seo:title\nA,${long}\nB,short\nC,${long}\n`, {
      profileId: '00000000-0000-4000-8000-0000000000f1',
      loadProfile: profile(true),
      dryRun: true,
    });
    expect(report.warnings).toEqual([{ kind: 'seo_display_length', column: 'seo:title', limit: 60, rows: 2, firstRows: [2, 4] }]);
    expect(report.fieldErrors).toEqual([{ rowNumber: 3, column: 'seo:title', code: 'too_long' }]);
    expect(importExportImportReportSchema.safeParse(report).success).toBe(true);
  });
});

/**
 * Issue #3006 — a "CSV UTF-8" file saved by Excel on a Polish Windows separates its cells with
 * semicolons; the centre reads the separator from the header row, for products as for every entity.
 */
describe('ImportExportService — a semicolon-separated products file (#3006)', () => {
  it('reads the columns of a semicolon file, a bare comma in a cell being text', async () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    const seen: unknown[][] = [];
    const ports = {
      salesChannels: { listAll: async () => [] },
      catalogAttributes: { listAll: async () => [] },
      catalogProducts: { findBySkus: async () => [] },
      catalogBulkImport: {
        importProducts: async (rows: readonly unknown[]) => {
          seen.push([...rows]);
          return { imported: rows.length, errors: [] };
        },
      },
    } as unknown as Ports;
    const report = await service2(ports).importFromCsv('products', '\uFEFFsku;name\r\nA-1;Wiertarka, 18 V\r\n', {
      profileId: '00000000-0000-4000-8000-0000000000f1',
      loadProfile: async () => ({
        id: '00000000-0000-4000-8000-0000000000f1',
        name: 'p',
        entity: 'products' as const,
        sourceLanguageForGlobal: null,
        localeMapping: [],
        allowSeoColumns: false,
        createdAt: '2026-12-23T00:00:00.000Z',
        updatedAt: '2026-12-23T00:00:00.000Z',
      }),
    });
    expect(report.errors).toEqual([]);
    expect(seen.flat()).toMatchObject([{ sku: 'A-1', cells: [{ field: 'name', op: { op: 'set', value: 'Wiertarka, 18 V' } }] }]);
  });
});

function service2(ports: Ports): InstanceType<typeof ImportExportService> {
  return new ImportExportService(ports);
}

/**
 * Spec 216 (`contracts/products-csv-seo.md` §6, research R-10; T044) — the products export starts with a
 * UTF-8 byte order mark; an entity that does not declare one (stock) writes none.
 */
describe('ImportExportService — the export byte order mark (216)', () => {
  it('writes one before the products header only when SEO columns are asked for, and none before the stock header', async () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    present.add('seo');
    const s = service2({
      catalogProducts: { listAll: async () => [] },
      catalogBulkImport: { exportScopedValues: async () => ({ columns: [], values: {} }) },
      catalogAttributes: { listAll: async () => [] },
      inventory: { listAll: async () => [] },
    } as unknown as Ports);
    // Coordinator ruling (2026-12-23): the default export is today's bytes.
    expect((await s.exportToCsv('products')).startsWith('id,sku,')).toBe(true);
    expect((await s.exportFile('products', { columns: 'catalog' })).csv.startsWith('id,sku,')).toBe(true);
    expect((await s.exportFile('products', { columns: 'all' })).csv.startsWith('\uFEFFid,sku,')).toBe(true);
    expect((await s.exportFile('products', { columns: 'seo' })).csv.startsWith('\uFEFFsku')).toBe(true);
    expect((await s.exportToCsv('stock')).startsWith('\uFEFF')).toBe(false);
  });
});

/**
 * Coordinator ruling on T032 (2026-12-23) — a file error's issue may carry a machine `code` and the
 * `column` it is about; the centre's `400 VALIDATION_FAILED` keeps them beside `path` and `issue`, and
 * an issue without them is `{ path, issue }` as before.
 */
describe('ImportExportService — file error issue codes (216)', () => {
  it('keeps an issue code and column in the refusal details', async () => {
    present.clear();
    for (const owner of ALL_OWNERS) present.add(owner);
    const { ImportFileError } = await import('./adapter.js');
    const s = service2({} as Ports);
    const adapter = (s as unknown as { adapterFor(entity: string): Record<string, unknown> }).adapterFor('stock');
    adapter['importRows'] = async () => {
      throw new ImportFileError('stock', ['a: off', 'b: unknown'], [{ code: 'seo_switched_off', column: 'a' }, undefined]);
    };
    const refusal = await s.importFromCsv('stock', 'product_sku,variant_id,on_hand\nA,,1\n').catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      details: [
        { path: 'header', issue: 'a: off', code: 'seo_switched_off', column: 'a' },
        { path: 'header', issue: 'b: unknown' },
      ],
    });
    expect((refusal as { details: unknown[] }).details[1]).toEqual({ path: 'header', issue: 'b: unknown' });
  });
});
