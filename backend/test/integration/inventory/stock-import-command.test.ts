import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CommandBus } from '../../../src/commands/index.js';
import { InventoryStockImportService } from '../../../../packages/modules/inventory/src/backend/services/stock-import.service.js';
import { CatalogProductReadService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-product-read.service.js';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { StockLevel } from '../../helpers/package-entities.js';
import { DEFAULT_WAREHOUSE_ID } from '@endora-commerce/mod-inventory/backend';
import { Product } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * Feature 075 / D-74 — the stock half of the bulk import.
 *
 * The rows are `stock_levels`, and `import_export` was writing them while
 * declaring `catalog` and `auth` as its only dependencies — an edge no check in
 * the tree could see. It addressed the seeded warehouse by a **copy** of this
 * module's deterministic UUID, pasted into a function body, which
 * `check:module-boundary` is structurally unable to report because it reads
 * import specifiers. Both come back here with the write.
 */
describe('InventoryStockImportService — one Command per run [real DB]', () => {
  let h: BackendServerHandle;
  let service: InventoryStockImportService;

  beforeAll(async () => {
    h = await setupBackendServer();
    const commandBus = new CommandBus(h.orm, h.auditLogService, h.eventBus);
    service = new InventoryStockImportService(commandBus, new CatalogProductReadService(h.em), h.em);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const run = async <T>(what: string, fn: () => Promise<T>): Promise<T> =>
    withSystemScope(`feature 075 D-74 test — ${what}`, fn);

  const auditCount = async (): Promise<number> =>
    h.em().count(AuditLogEntry, { action: 'inventory.stock_levels.import' });

  it('applies a run into the seeded default warehouse and audits it once', async () => {
    const before = await auditCount();

    const report = await run('valid stock run', () =>
      service.importStockLevels([{ productSku: 'EXAMPLE-SIMPLE-001', onHand: 41 }]),
    );

    expect(report).toEqual({ imported: 1, errors: [] });
    const product = await h.em().findOneOrFail(Product, { sku: 'EXAMPLE-SIMPLE-001' });
    const level = await h.em().findOneOrFail(StockLevel, {
      productId: product.id,
      warehouseId: DEFAULT_WAREHOUSE_ID,
      variantId: null,
    });
    expect(level.onHand).toBe(41);
    expect(await auditCount()).toBe(before + 1);
  });

  it('updates the level a previous run created rather than inserting a second one', async () => {
    await run('second stock run', () =>
      service.importStockLevels([{ productSku: 'EXAMPLE-SIMPLE-001', onHand: 7 }]),
    );

    const product = await h.em().findOneOrFail(Product, { sku: 'EXAMPLE-SIMPLE-001' });
    const levels = await h.em().find(StockLevel, {
      productId: product.id,
      warehouseId: DEFAULT_WAREHOUSE_ID,
      variantId: null,
    });
    expect(levels).toHaveLength(1);
    expect(levels[0]?.onHand).toBe(7);
  });

  it('stores the other rows when one SKU does not resolve, and names that one (issue #3558)', async () => {
    const product = await h.em().findOneOrFail(Product, { sku: 'EXAMPLE-SIMPLE-001' });
    const beforeAudit = await auditCount();

    const report = await run('unknown sku', () =>
      service.importStockLevels([
        { productSku: 'EXAMPLE-SIMPLE-001', onHand: 999 },
        { productSku: 'SI-NO-SUCH-SKU', onHand: 1 },
      ]),
    );

    expect(report.imported).toBe(1);
    expect(report.errors).toEqual([{ index: 1, reason: 'unknown product_sku: SI-NO-SUCH-SKU' }]);
    const reloaded = await h.em().findOneOrFail(StockLevel, {
      productId: product.id,
      warehouseId: DEFAULT_WAREHOUSE_ID,
      variantId: null,
    });
    expect(reloaded.onHand).toBe(999);
    expect(await auditCount()).toBe(beforeAudit + 1);
  });

  it('stores and audits nothing when no row resolves', async () => {
    const beforeAudit = await auditCount();
    expect(await run('only unknown skus', () => service.importStockLevels([{ productSku: 'SI-NO-SUCH-SKU', onHand: 1 }]))).toEqual({
      imported: 0,
      errors: [{ index: 0, reason: 'unknown product_sku: SI-NO-SUCH-SKU' }],
    });
    expect(await auditCount()).toBe(beforeAudit);
  });

  it('audits nothing for an empty run', async () => {
    const before = await auditCount();
    expect(await run('empty stock run', () => service.importStockLevels([]))).toEqual({
      imported: 0,
      errors: [],
    });
    expect(await auditCount()).toBe(before);
  });
});
