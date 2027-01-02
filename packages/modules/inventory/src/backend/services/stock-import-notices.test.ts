import { describe, expect, it, vi } from 'vitest';
import type { WarehouseStock } from './low-stock-rule.js';
import { StockImportNotifier, deliverStockImportNotices, noticesOf, type ImportedProduct, type StockImportNotices } from './stock-import-notices.js';

/** Issue #3589 — what a stock file tells, and how it is handed over. */
const product = (id: string, before: number, after: number, more: Partial<ImportedProduct> = {}): ImportedProduct => ({
  productId: id,
  perVariant: false,
  before,
  after,
  warehouses: before === after ? [] : [{ warehouseId: 'w', before, after }],
  raised: after > before,
  ...more,
});
const tracked = (id: string, lowStockThreshold: number | null = 5, manageStock = true) => ({
  id,
  lowStockThreshold,
  lowStockThresholdMode: 'cumulative' as const,
  manageStock,
});
/** What the products have now, all in one warehouse. */
const now = (products: readonly ImportedProduct[]): Map<string, WarehouseStock[]> =>
  new Map(products.map((one) => [one.productId, [{ warehouseId: 'w', code: 'w', name: 'W', onHand: one.after, explicitThreshold: null, defaultThreshold: null }]]));

const lowered = (productId: string, before: number, after: number) => ({ productId, before, after, warehouses: [{ warehouseId: 'w', before, after }] });

describe('what a file tells', () => {
  it('names a product only when it crossed its threshold downwards in this file', () => {
    const products = [product('crossed', 9, 5), product('still', 6, 6), product('below', 4, 1), product('rose', 1, 5), product('none', 9, 0), product('off', 9, 0)];
    const catalog = [tracked('crossed'), tracked('still'), tracked('below'), tracked('rose'), tracked('none', null), tracked('off', 5, false)];
    expect(noticesOf(products, catalog, now(products)).lowered).toEqual([lowered('crossed', 9, 5)]);
  });

  it('names each product of which more may be ordered, once', () => {
    const { restocked, lowered } = noticesOf(
      [product('more', 7, 10), product('variant', 3, 3, { perVariant: true, raised: true }), product('less', 3, 1), product('same', 3, 3)],
      [],
      new Map(),
    );
    expect(restocked).toEqual([{ productId: 'more' }, { productId: 'variant' }]);
    expect(lowered).toEqual([]);
  });

  it('marks a product whose total is that of its variants', () => {
    const products = [product('own', 9, 2, { perVariant: true })];
    expect(noticesOf(products, [tracked('own')], now(products)).lowered).toEqual([{ ...lowered('own', 9, 2), ofVariants: true }]);
  });

  it('asks each warehouse when the thresholds are per warehouse (issue #4013)', () => {
    const moved = product('moved', 20, 24, { warehouses: [{ warehouseId: 'a', before: 10, after: 4 }, { warehouseId: 'b', before: 10, after: 20 }] });
    const stock = (explicitThreshold: number): Map<string, WarehouseStock[]> =>
      new Map([['moved', ['a', 'b'].map((id) => ({ warehouseId: id, code: id, name: id, onHand: id === 'a' ? 4 : 20, explicitThreshold, defaultThreshold: null }))]]);
    const perWarehouse = [{ ...tracked('moved', null), lowStockThresholdMode: 'per_warehouse' as const }];
    expect(noticesOf([moved], perWarehouse, stock(5)).lowered).toEqual([{ productId: 'moved', before: 20, after: 24, warehouses: moved.warehouses }]);
    expect(noticesOf([moved], perWarehouse, stock(3)).lowered).toEqual([]);
  });
});

describe('the hand-over', () => {
  const setup = (add: (notices: StockImportNotices) => Promise<boolean>) => {
    const deliver = vi.fn<(notices: StockImportNotices) => Promise<unknown[]>>(() => Promise.resolve([]));
    const log = { error: vi.fn() };
    // Every product asked about has 1 piece, in one warehouse.
    const execute = async (_sql: string, [ids]: [string]) =>
      (JSON.parse(ids) as string[]).map((id) => ({ product_id: id, warehouse_id: 'w', code: 'w', name: 'W', on_hand: '1', explicit_threshold: null, default_threshold: null }));
    const notifier = new StockImportNotifier({ emFactory: () => ({ find: async () => [], execute }) as never, queue: { add }, sendNotices: deliver, log });
    return { deliver, log, notifier };
  };

  it('leaves the messages to the queue, one job per file', async () => {
    const add = vi.fn(async () => true);
    const { deliver, notifier } = setup(add);
    await notifier.announce([product('a', 9, 1), product('b', 9, 1)], [tracked('a'), tracked('b')], 'file-1');
    expect(add).toHaveBeenCalledExactlyOnceWith({
      importId: 'file-1',
      lowered: [lowered('a', 9, 1), lowered('b', 9, 1)],
      restocked: [],
    });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('asks nothing of the queue when there is nothing to tell or nobody waits', async () => {
    const add = vi.fn(async () => true);
    const { notifier } = setup(add);
    await notifier.announce([product('a', 0, 5)], [tracked('a')], 'file-2');
    expect(add).not.toHaveBeenCalled();
  });

  it('sends the messages itself, without the import waiting, when the queue does not take them', async () => {
    const { deliver, log, notifier } = setup(() => Promise.reject(new Error('no redis')));
    let send!: (failures: unknown[]) => void;
    deliver.mockImplementation(() => new Promise((resolve) => (send = resolve)));
    await notifier.announce([product('a', 9, 1)], [tracked('a')], 'file-3');
    expect(deliver).toHaveBeenCalledOnce();
    expect(log.error).toHaveBeenCalledOnce();
    send([]);
    await notifier.settled();
  });

  it('never fails the import', async () => {
    const { deliver, log, notifier } = setup(async () => false);
    deliver.mockResolvedValue([new Error('no mail server')]);
    await notifier.announce([product('a', 9, 1)], [tracked('a')]);
    await notifier.settled();
    expect(log.error).toHaveBeenCalledOnce();
  });
});

describe('the job', () => {
  it('goes on after a product that fails, and answers what failed', async () => {
    const sendDigest = vi.fn(async () => undefined);
    const tellWhoCanOrder = vi.fn(async (productId: string) => {
      if (productId === 'a') throw new Error('mail server');
      return { notified: 1 };
    });
    const notices = { importId: 'file-4', lowered: [], restocked: [{ productId: 'a' }, { productId: 'b' }] };
    const services = { lowStock: { sendDigest }, availability: { tellWhoCanOrder } };
    expect(await deliverStockImportNotices(services, notices)).toEqual([new Error('mail server')]);
    expect(sendDigest).toHaveBeenCalledExactlyOnceWith('file-4', []);
    expect(tellWhoCanOrder).toHaveBeenCalledTimes(2);
  });
});
