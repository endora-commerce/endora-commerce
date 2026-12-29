import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CommandBus } from '../../../src/commands/index.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { InventoryStockImportService } from '../../../../packages/modules/inventory/src/backend/services/stock-import.service.js';
import { InventoryReservationApplyService } from '../../../../packages/modules/inventory/src/backend/services/inventory-reservation-apply-port.js';
import { CatalogProductReadService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-product-read.service.js';

/**
 * Issue #2899 — a stock import takes its `stock_levels` rows in the order an order placement and
 * a stock synchronisation's completion take them, ascending by (product, variant, warehouse), so
 * it cannot deadlock with either.
 *
 * Every interleaving is held by a row lock and observed in `pg_stat_activity`, never by a sleep.
 * The products' ids are ascending; their stock rows are stored, and named by the file, the other
 * way round, so an import that takes them in either of those orders meets the other writer
 * head-on.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const SYNCS = '/api/v1/external/inventory/stock-syncs';

interface Item {
  id: string;
  sku: string;
}

describe('a stock import takes its rows in the shared order (#2899) [real DB]', () => {
  let h: BackendServerHandle;
  let importService: InventoryStockImportService;
  const placement = new InventoryReservationApplyService();

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

  beforeAll(async () => {
    h = await setupBackendServer();
    importService = new InventoryStockImportService(
      new CommandBus(h.orm, h.auditLogService, h.eventBus),
      new CatalogProductReadService(h.em),
      h.em,
    );
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function createWarehouse(): Promise<{ id: string; code: string }> {
    const code = `lock-${randomUUID().slice(0, 8)}`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/warehouses',
      payload: { name: code, code },
      cookies: ADMIN,
    });
    expect(res.statusCode, res.body).toBe(201);
    return { id: (res.json() as { data: { id: string } }).data.id, code };
  }

  /** `count` products with ascending ids and, stored in the opposite order, a row of 5 each. */
  async function stocked(count: number, warehouseId: string): Promise<Item[]> {
    const tag = randomUUID().slice(0, 23);
    const items = Array.from({ length: count }, (_, i) => ({
      id: `${tag}-${String(i + 1).padStart(12, '0')}`,
      sku: `LOCK-${tag}-${i + 1}`,
    }));
    for (const { id, sku } of items) {
      await sql(
        `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "created_at", "updated_at")
         values (?, ?, ?, 'simple', 'active', 'Lock order product', null, now(), now())`,
        [id, sku, sku.toLowerCase()],
      );
    }
    const levelTag = randomUUID().slice(0, 23);
    for (const [stored, { id }] of [...items].reverse().entries()) {
      await sql(
        `insert into "stock_levels" ("id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", "created_at", "updated_at")
         values (?, ?, null, ?, 5, 0, now(), now())`,
        [`${levelTag}-${String(stored + 1).padStart(12, '0')}`, id, warehouseId],
      );
    }
    return items;
  }

  const onHand = async (items: Item[], warehouseId: string): Promise<number[]> => {
    const rows = await sql<{ product_id: string; on_hand: number }>(
      `select "product_id", "on_hand" from "stock_levels" where "warehouse_id" = ? order by "product_id"`,
      [warehouseId],
    );
    expect(rows.map((row) => row.product_id)).toEqual(items.map((item) => item.id));
    return rows.map((row) => row.on_hand);
  };

  /** Polls until `n` backends wait on a lock — an observed state, never a sleep. */
  async function untilWaiting(n: number, what: string): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const [row] = await sql<{ n: number }>(
        `select count(*)::int as "n" from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and query ilike '%stock_levels%'`,
      );
      if (row!.n >= n) return;
      if (Date.now() > deadline) throw new Error(`never reached: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** The two imports, each given its rows last product first, setting every row to 40. */
  const IMPORTS = [
    {
      name: 'the CSV import of one warehouse',
      run: async (items: Item[], warehouse: { id: string; code: string }): Promise<void> => {
        const csv = ['sku,onHand', ...[...items].reverse().map((item) => `${item.sku},40`)].join('\n');
        const res = await h.app.inject({
          method: 'POST',
          url: '/api/v1/admin/inventory/import',
          payload: { csv, warehouseId: warehouse.id },
          cookies: ADMIN,
        });
        expect(res.statusCode, res.body).toBe(200);
      },
    },
    {
      name: 'the bulk import port',
      run: async (items: Item[], warehouse: { id: string; code: string }): Promise<void> => {
        const report = await withSystemScope('issue #2899 test — bulk stock import', () =>
          importService.importStockLevels(
            [...items].reverse().map((item) => ({ productSku: item.sku, onHand: 40, warehouseCode: warehouse.code })),
          ),
        );
        expect(report).toEqual({ imported: items.length, errors: [] });
      },
    },
  ];

  describe.each(IMPORTS)('$name', ({ run }) => {
    it('and an order placement both succeed', async () => {
      const warehouse = await createWarehouse();
      const items = await stocked(2, warehouse.id);
      const lock = (em: Parameters<typeof placement.lockAvailabilityForPlacement>[0], item: Item) =>
        placement.lockAvailabilityForPlacement(em, { productId: item.id, variantId: null, warehouseIds: [warehouse.id] });

      let importing: Promise<unknown> = Promise.resolve();
      const placing = h
        .em()
        .fork()
        .transactional(async (em) => {
          await lock(em, items[0]!);
          importing = run(items, warehouse).then(() => 'imported', (error: unknown) => error);
          await untilWaiting(1, 'the import waits on the row the placement holds');
          await lock(em, items[1]!);
          return 'placed';
        })
        .catch((error: unknown) => error);

      expect(await placing).toBe('placed');
      expect(await importing).toBe('imported');
      expect(await onHand(items, warehouse.id)).toEqual([40, 40]);
    });

    it('and the completion of a stock synchronisation both succeed', async () => {
      const warehouse = await createWarehouse();
      const items = await stocked(3, warehouse.id);
      const minted = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/api-keys',
        payload: { name: `lock order ${randomUUID().slice(0, 6)}`, scopes: ['inventory:write'] },
        cookies: ADMIN,
      });
      const headers = { authorization: `Bearer ${(minted.json() as { data: { bearerToken: string } }).data.bearerToken}` };
      const started = await h.app.inject({
        method: 'POST',
        url: SYNCS,
        headers,
        payload: { snapshotAt: new Date(Date.now() - 60_000).toISOString(), warehouseCode: warehouse.code },
      });
      expect(started.statusCode, started.body).toBe(201);
      const { syncId } = (started.json() as { data: { syncId: string } }).data;
      const staged = await h.app.inject({
        method: 'PUT',
        url: `${SYNCS}/${syncId}/batches/1`,
        headers,
        payload: { items: items.map((item) => ({ sku: item.sku, quantity: 70 })) },
      });
      expect(staged.statusCode, staged.body).toBe(200);

      // The middle row is held, so each writer takes what comes before it in its own order.
      let importing: Promise<unknown> = Promise.resolve();
      let completing: Promise<{ statusCode: number; body: string }> | undefined;
      await h
        .em()
        .fork()
        .transactional(async (em) => {
          await em.execute(`select 1 from "stock_levels" where "product_id" = ? for update`, [items[1]!.id]);
          importing = run(items, warehouse).then(() => 'imported', (error: unknown) => error);
          await untilWaiting(1, 'the import waits on the held row');
          completing = h.app
            .inject({ method: 'POST', url: `${SYNCS}/${syncId}/complete`, headers, payload: { batchCount: 1 } })
            .then((res) => ({ statusCode: res.statusCode, body: res.body }));
          await untilWaiting(2, 'the completion waits too');
        });

      expect(await importing).toBe('imported');
      expect(await completing).toMatchObject({ statusCode: 200 });
      // The completion came second, so its quantities are the ones that stay.
      expect(await onHand(items, warehouse.id)).toEqual([70, 70, 70]);
    });
  });
});
