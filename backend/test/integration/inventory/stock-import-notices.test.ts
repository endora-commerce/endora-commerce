import { randomUUID } from 'node:crypto';
import { Queue, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogProductReadPort, InventoryStockImportPort, StockLevelImportRow } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { buyerChannelIds, createMinimumProduct, createMinimumVariant, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';
import { InventoryStockImportService } from '../../../../packages/modules/inventory/src/backend/services/stock-import.service.js';
import type { StockImportNotices, StockImportNotifier } from '../../../../packages/modules/inventory/src/backend/services/stock-import-notices.js';
import {
  STOCK_IMPORT_NOTICES_QUEUE,
  createStockImportNoticesQueue,
  startStockImportNotices,
} from '../../../../packages/modules/inventory/src/backend/workers/stock-import-notices-worker.js';

/**
 * Issue #3589 — what a stock file tells: the operator one low-stock message for the whole file, and
 * the customers who wait for a product, once each. The test server offers no queue, so the messages
 * are sent by this process after the import has answered.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };

interface Product {
  id: string;
  sku: string;
}
interface Delivery {
  kind: string;
  to: string;
  subject: string;
  message_id: string;
}

describe('the messages of a stock file (issue #3589) [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  let channels: string[] = [];
  let seq = 0;

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];
  const cradle = () =>
    h.container.cradle as never as {
      inventoryStockImportPort: InventoryStockImportPort;
      catalogProductReadPort: CatalogProductReadPort;
      stockImportNotifier: StockImportNotifier;
    };

  beforeAll(async () => {
    h = await setupBackendServer();
    channels = await buyerChannelIds(h.em());
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });
  beforeEach(() => {
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', `stock-${randomUUID()}@example.test`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** A product with the threshold 5 and `onHand` pieces in the default warehouse. */
  async function product(onHand: number, type: 'simple' | 'configurable' = 'simple'): Promise<Product> {
    seq += 1;
    const sku = `SN-${RUN}-${seq}`;
    const { id } = await createMinimumProduct(h.em(), { sku, nameEn: `Item ${sku}`, namePl: `Towar ${sku}`, type, channelIds: channels });
    await sql(`update products set manage_stock = true, low_stock_threshold = 5 where id = ?`, [id]);
    await file([{ productSku: sku, onHand }]);
    return { id, sku };
  }

  const file = (rows: StockLevelImportRow[]) => cradle().inventoryStockImportPort.importStockLevels(rows);

  /** Somebody waits for `productId`; answers the address. */
  async function waits(productId: string, variantId: string | null = null): Promise<string> {
    const email = `waits-${randomUUID()}@example.test`;
    await sql(
      `insert into availability_notifications (id, product_id, variant_id, email, status, requested_at) values (gen_random_uuid(), ?, ?, ?, 'queued', now())`,
      [productId, variantId, email],
    );
    return email;
  }

  const recipient = () => process.env['INVENTORY_LOW_STOCK_RECIPIENT']!;
  const sentTo = (to: string): Promise<Delivery[]> =>
    sql(`select "kind", "recipient" as "to", "subject", "message_id" from "email_deliveries" where "recipient" = ? order by "created_at"`, [to]);
  /** Runs an import and waits until its messages have been sent. */
  const settled = async (work: () => Promise<unknown>): Promise<void> => {
    await work();
    await cradle().stockImportNotifier.settled();
  };

  it('names every product that reached its threshold in one message, over all transactions of the file', async () => {
    const low = await product(9);
    const plenty = await product(9);
    const already = await product(3);
    const shirt = await product(9, 'configurable');
    const red = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-R`);
    const blue = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-B`);
    const rows: StockLevelImportRow[] = [
      { productSku: low.sku, onHand: 5 },
      { productSku: plenty.sku, onHand: 6 },
      { productSku: already.sku, onHand: 2 },
      // 9 shared pieces become 4 over both variants.
      { productSku: shirt.sku, variantId: red, onHand: 3 },
      { productSku: shirt.sku, variantId: blue, onHand: 1 },
    ];
    await settled(() => file(rows));
    const sent = await sentTo(recipient());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'low_stock_digest' });
    expect(sent[0]!.subject).toMatch(/: 2$/);

    await settled(() => file(rows));
    expect(await sentTo(recipient())).toHaveLength(1);
  });

  it('compares a product that counts per variant by its total', async () => {
    const shirt = await product(0, 'configurable');
    const red = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-R`);
    const blue = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-B`);
    await file([{ productSku: shirt.sku, variantId: red, onHand: 8 }, { productSku: shirt.sku, variantId: blue, onHand: 0 }]);
    // One variant is sold out, the product still has 8 pieces.
    await settled(() => file([{ productSku: shirt.sku, variantId: red, onHand: 0 }, { productSku: shirt.sku, variantId: blue, onHand: 8 }]));
    expect(await sentTo(recipient())).toEqual([]);
    await settled(() => file([{ productSku: shirt.sku, variantId: blue, onHand: 5 }]));
    expect(await sentTo(recipient())).toHaveLength(1);
  });

  it('reports what an import stored before it broke off', async () => {
    const low = await product(9);
    const shirt = await product(9, 'configurable');
    const red = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-R`);
    const bus = new CommandBus(h.orm, h.auditLogService, h.eventBus);
    const run = bus.run.bind(bus);
    let calls = 0;
    vi.spyOn(bus, 'run').mockImplementation(((command: never) => {
      calls += 1;
      return calls === 1 ? run(command) : Promise.reject(new Error('connection lost'));
    }) as never);
    const service = new InventoryStockImportService(bus, cradle().catalogProductReadPort, h.em, undefined, cradle().stockImportNotifier);
    await settled(async () => {
      const report = await service.importStockLevels([
        { productSku: low.sku, onHand: 1 },
        { productSku: shirt.sku, variantId: red, onHand: 1 },
      ]);
      expect(report.imported).toBe(1);
    });
    const sent = await sentTo(recipient());
    expect(sent.map((message) => message.subject)).toEqual([expect.stringMatching(/: 1$/)]);
  });

  it('tells everybody who waits for a product or any of its variants, once', async () => {
    const shirt = await product(0, 'configurable');
    const red = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-R`);
    const other = await product(0);
    const [forProduct, forRed, forOther] = [await waits(shirt.id), await waits(shirt.id, red), await waits(other.id)];
    await settled(() => file([{ productSku: shirt.sku, onHand: 7 }, { productSku: other.sku, onHand: 0 }]));
    expect(await sentTo(forProduct)).toEqual([expect.objectContaining({ kind: 'availability_back_in_stock' })]);
    expect(await sentTo(forRed)).toHaveLength(1);
    expect(await sentTo(forOther)).toEqual([]);

    await file([{ productSku: shirt.sku, onHand: 0 }]);
    await settled(() => file([{ productSku: shirt.sku, onHand: 7 }]));
    expect(await sentTo(forProduct)).toHaveLength(1);
    const statuses = await sql(`select status from availability_notifications where product_id = ?`, [shirt.id]);
    expect(statuses).toEqual([{ status: 'notified' }, { status: 'notified' }]);
  });

  it('tells only those who wait for the variant that came back when each has its own stock', async () => {
    const shirt = await product(0, 'configurable');
    const red = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-R`);
    const blue = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-B`);
    const [forRed, forBlue, forAny] = [await waits(shirt.id, red), await waits(shirt.id, blue), await waits(shirt.id)];
    await settled(() => file([{ productSku: shirt.sku, variantId: red, onHand: 6 }, { productSku: shirt.sku, variantId: blue, onHand: 0 }]));
    expect(await sentTo(forRed)).toHaveLength(1);
    expect(await sentTo(forAny)).toHaveLength(1);
    expect(await sentTo(forBlue)).toEqual([]);
  });

  it('gives the file of one warehouse the same one message, and tells its customers once', async () => {
    const lows = [await product(9), await product(9)];
    const back = await product(0);
    const waiting = await waits(back.id);
    const [warehouse] = await sql<{ id: string }>(`select w.id from warehouses w join stock_levels sl on sl.warehouse_id = w.id where sl.product_id = ?`, [back.id]);
    const importIds = new Set<unknown>();
    const off = h.eventBus.on('inventory.adjusted.v1' as never, ((payload: { importId?: string }) => importIds.add(payload.importId)) as never);
    await settled(async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/inventory/import',
        cookies: ADMIN,
        payload: { warehouseId: warehouse!.id, csv: ['sku,onHand', ...lows.map((p) => `${p.sku},2`), `${back.sku},8`].join('\n') },
      });
      expect(res.statusCode, res.body).toBe(200);
    });
    off();
    const sent = await sentTo(recipient());
    expect(sent.map((message) => message.kind)).toEqual(['low_stock_digest']);
    expect(sent[0]!.subject).toMatch(/: 2$/);
    expect(await sentTo(waiting)).toHaveLength(1);
    // The events of the file are still announced, and name it.
    expect(importIds.size).toBe(1);
    expect(sent[0]!.message_id).toBe(`inventory.low-stock-digest:${[...importIds][0]}`);
  });
});

describe('the queue of the messages (real Redis and BullMQ)', () => {
  let redis: Redis;
  let queue: Queue;
  let producer: ReturnType<typeof createStockImportNoticesQueue>;
  const workers: Worker[] = [];
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
  const notices = (): StockImportNotices => ({ importId: randomUUID(), lowered: [], restocked: [{ productId: randomUUID(), variantId: null }] });
  const start = (deliver: (told: StockImportNotices) => Promise<unknown[]>, processRunsWorkers = true) =>
    startStockImportNotices({ processRunsWorkers, moduleQueueRedis: redis, deliver, log, attach: (worker) => void workers.push(worker) });

  beforeAll(() => {
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    queue = new Queue(STOCK_IMPORT_NOTICES_QUEUE, { connection: redis });
  });
  beforeEach(async () => {
    await queue.obliterate({ force: true });
    producer = createStockImportNoticesQueue(redis);
  });
  afterEach(async () => {
    await Promise.all(workers.splice(0).map((worker) => worker.close()));
    await producer.close();
  });
  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await redis.quit();
  });

  it('delivers one job per file in a process that runs workers', async () => {
    const told = notices();
    expect(await producer.add(told)).toBe(true);
    expect(await producer.add(told)).toBe(true);
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 1 });

    const deliver = vi.fn(async () => []);
    expect(start(deliver, false)).toBe(false);
    expect(start(deliver)).toBe(true);
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledExactlyOnceWith(told), { timeout: 10_000 });
  });

  it('keeps a job that failed for another try', async () => {
    const deliver = vi.fn(async () => [new Error('mail server')]);
    start(deliver);
    await producer.add(notices());
    await vi.waitFor(async () => expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 1 }), { timeout: 10_000 });
    expect(deliver).toHaveBeenCalledOnce();
  });

  it('sends the low-stock message of a file once when a message to a customer fails', async () => {
    const told: StockImportNotices = { ...notices(), lowered: [{ productId: randomUUID(), before: 9, after: 1 }] };
    const lowered: string[] = [];
    let customers = 0;
    start(async (part) => {
      lowered.push(...part.lowered.map((product) => product.productId));
      customers += part.restocked.length;
      return part.restocked.length > 0 ? [new Error('mail server')] : [];
    });
    await producer.add(told);
    await vi.waitFor(async () => expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 1 }), { timeout: 10_000 });
    await (await queue.getDelayed())[0]!.promote();
    await vi.waitFor(() => expect(customers).toBe(2), { timeout: 10_000 });
    expect(lowered).toEqual(told.lowered.map((product) => product.productId));
  });

  it('takes nothing when the host offers no queue', async () => {
    expect(await createStockImportNoticesQueue(undefined).add(notices())).toBe(false);
  });
});
