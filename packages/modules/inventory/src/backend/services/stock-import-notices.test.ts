import { describe, expect, it, vi } from 'vitest';
import { StockImportNotifier, deliverStockImportNotices, noticesOf, type ImportedProduct, type StockImportNotices } from './stock-import-notices.js';

/** Issue #3589 — what a stock file tells, and how it is handed over. */
const product = (id: string, before: number, after: number, more: Partial<ImportedProduct> = {}): ImportedProduct => ({
  productId: id,
  perVariant: false,
  before,
  after,
  variantsBack: [],
  ...more,
});
const tracked = (id: string, lowStockThreshold: number | null = 5, manageStock = true) => ({ id, lowStockThreshold, manageStock });

describe('what a file tells', () => {
  it('names a product only when it crossed its threshold downwards in this file', () => {
    const products = [product('crossed', 9, 5), product('still', 6, 6), product('below', 4, 1), product('rose', 1, 5), product('none', 9, 0), product('off', 9, 0)];
    const catalog = [tracked('crossed'), tracked('still'), tracked('below'), tracked('rose'), tracked('none', null), tracked('off', 5, false)];
    expect(noticesOf(products, catalog).lowered).toEqual([{ productId: 'crossed', before: 9, after: 5 }]);
  });

  it('brings back a shared product for every variant, and a product per variant for the ones that have stock', () => {
    const { restocked, lowered } = noticesOf(
      [product('shared', 0, 3), product('own', 0, 3, { perVariant: true, variantsBack: ['red'] }), product('more', 2, 6, { perVariant: true, variantsBack: ['blue'] })],
      [],
    );
    expect(restocked).toEqual([
      { productId: 'shared', variantId: null, everyVariant: true },
      { productId: 'own', variantId: 'red' },
      { productId: 'own', variantId: null },
      { productId: 'more', variantId: 'blue' },
    ]);
    expect(lowered).toEqual([]);
  });

  it('marks a product whose total is that of its variants', () => {
    expect(noticesOf([product('own', 9, 2, { perVariant: true })], [tracked('own')]).lowered).toEqual([
      { productId: 'own', before: 9, after: 2, ofVariants: true },
    ]);
  });
});

describe('the hand-over', () => {
  const setup = (add: (notices: StockImportNotices) => Promise<boolean>) => {
    const deliver = vi.fn<(notices: StockImportNotices) => Promise<unknown[]>>(() => Promise.resolve([]));
    const log = { error: vi.fn() };
    const notifier = new StockImportNotifier({ emFactory: () => ({ find: async () => [] }) as never, queue: { add }, sendNotices: deliver, log });
    return { deliver, log, notifier };
  };

  it('leaves the messages to the queue, one job per file', async () => {
    const add = vi.fn(async () => true);
    const { deliver, notifier } = setup(add);
    await notifier.announce([product('a', 9, 1), product('b', 9, 1)], [tracked('a'), tracked('b')], 'file-1');
    expect(add).toHaveBeenCalledExactlyOnceWith({
      importId: 'file-1',
      lowered: [{ productId: 'a', before: 9, after: 1 }, { productId: 'b', before: 9, after: 1 }],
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
    const handleRestocked = vi.fn(async (stock: { productId: string }) => {
      if (stock.productId === 'a') throw new Error('mail server');
    });
    const notices = { importId: 'file-4', lowered: [], restocked: [{ productId: 'a', variantId: null }, { productId: 'b', variantId: null }] };
    const services = { lowStock: { sendDigest }, availability: { handleRestocked } };
    expect(await deliverStockImportNotices(services, notices)).toEqual([new Error('mail server')]);
    expect(sendDigest).toHaveBeenCalledExactlyOnceWith('file-4', []);
    expect(handleRestocked).toHaveBeenCalledTimes(2);
  });
});
