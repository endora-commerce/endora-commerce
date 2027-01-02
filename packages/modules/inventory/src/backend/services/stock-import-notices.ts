import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductRecord } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { AvailabilityNotification } from '../entities/availability-notification.entity.js';
import type { AvailabilityWorker } from './availability-worker.js';
import type { LowStockAlertService, LowStockChange, LowStockWarehouseChange } from './low-stock-alert-service.js';
import { loweredBy, readWarehouseStock, type LowStockProduct, type WarehouseStock } from './low-stock-rule.js';
import { onHandByWarehouse, perVariantProducts, sumOnHand, type PerVariantSwitch } from './stock-scope.js';

/**
 * What a stock file has to tell somebody — issue #3589.
 *
 * A file changes thousands of products at once, so nothing is sent per row: the operator gets one
 * low-stock message for the whole file, and the customers who wait for a product that is back are
 * told from a queue, so that the import does not wait for their messages. Both files use it: the one
 * of *Import / Export*, which stores itself in several transactions, and the file of one warehouse.
 */

/** One stored quantity of a file: what its `stock_levels` row held before and holds now. */
export interface ImportedQuantity {
  productId: string;
  warehouseId: string;
  variantId: string | null;
  before: number;
  after: number;
}

/** What a file changed of one product, over all warehouses. */
export interface ImportedProduct {
  productId: string;
  perVariant: boolean;
  before: number;
  after: number;
  /** The warehouses whose quantity changed, with what counted there. */
  warehouses: LowStockWarehouseChange[];
  /** A quantity that counts grew, or the product counts per variant since: more of it may be ordered now. */
  raised: boolean;
}

/** A product of which more may be ordered now. Who is told, the worker decides when it sends. */
export interface RestockedStock {
  productId: string;
}

export interface StockImportNotices {
  /** The file. Its low-stock message carries the id. */
  importId: string;
  lowered: LowStockChange[];
  restocked: RestockedStock[];
}

/**
 * The totals of the products `quantities` belong to, before and after. Asked in the transaction that
 * stored them, after they were written; `switched` are the products that count per variant since.
 */
export async function importedProducts(
  em: EntityManager,
  quantities: readonly ImportedQuantity[],
  switched: readonly PerVariantSwitch[] = [],
): Promise<ImportedProduct[]> {
  const countedBefore = new Map(switched.map((product) => [product.productId, product.countedBefore]));
  const changed = quantities.filter((quantity) => quantity.before !== quantity.after);
  const productIds = [...new Set([...changed.map((quantity) => quantity.productId), ...countedBefore.keys()])];
  if (productIds.length === 0) return [];
  const perVariant = await perVariantProducts(em, productIds);
  const now = await onHandByWarehouse(em, productIds);
  // The own rows of a product that was switched hold what counted until then, but for what the file
  // itself wrote there.
  const until = await onHandByWarehouse(em, [...countedBefore.keys()], 'shared');

  const delta = new Map<string, Map<string, number>>();
  const raised = new Set(countedBefore.keys());
  for (const { productId, warehouseId, variantId, before, after } of changed) {
    // A quantity that counts nowhere changes no total: the product's own once it counts per variant.
    const counts = perVariant.has(productId) === (variantId !== null);
    if (counts && after > before) raised.add(productId);
    if (countedBefore.has(productId) ? variantId !== null : !counts) continue;
    const ofProduct = delta.get(productId) ?? new Map<string, number>();
    ofProduct.set(warehouseId, (ofProduct.get(warehouseId) ?? 0) + after - before);
    delta.set(productId, ofProduct);
  }
  return productIds.map((productId) => {
    const after = new Map((now.get(productId) ?? []).map((one) => [one.warehouseId, one.onHand]));
    const switched = countedBefore.has(productId);
    const before = new Map(switched ? (until.get(productId) ?? []).map((one) => [one.warehouseId, one.onHand]) : after);
    for (const [warehouseId, change] of delta.get(productId) ?? []) before.set(warehouseId, (before.get(warehouseId) ?? 0) - change);
    const total = sumOnHand(now.get(productId));
    const moved = [...(delta.get(productId)?.values() ?? [])].reduce((sum, change) => sum + change, 0);
    return {
      productId,
      perVariant: perVariant.has(productId),
      before: countedBefore.get(productId) ?? total - moved,
      after: total,
      warehouses: [...new Set([...before.keys(), ...after.keys()])]
        .map((warehouseId) => ({ warehouseId, before: before.get(warehouseId) ?? 0, after: after.get(warehouseId) ?? 0 }))
        .filter((one) => one.before !== one.after),
      raised: raised.has(productId),
    };
  });
}

type Thresholds = LowStockProduct & Pick<CatalogProductRecord, 'id'>;

/**
 * The products of a file that reached their low-stock threshold, and the stock that is back. `stock`
 * is what each has now, with the thresholds of its warehouses.
 */
export function noticesOf(
  products: readonly ImportedProduct[],
  catalog: readonly Thresholds[],
  stock: ReadonlyMap<string, readonly WarehouseStock[]>,
): Omit<StockImportNotices, 'importId'> {
  const byId = new Map(catalog.map((product) => [product.id, product]));
  const notices: Omit<StockImportNotices, 'importId'> = { lowered: [], restocked: [] };
  for (const { productId, perVariant, before, after, warehouses, raised } of products) {
    const product = byId.get(productId);
    const byWarehouse = new Map(warehouses.map((one) => [one.warehouseId, one.before]));
    if (product && loweredBy(product, { onHand: before, byWarehouse }, stock.get(productId) ?? [])) {
      notices.lowered.push({ productId, before, after, warehouses, ...(perVariant ? { ofVariants: true as const } : {}) });
    }
    if (raised) notices.restocked.push({ productId });
  }
  return notices;
}

export interface StockImportNoticesQueue {
  /** Answers whether a queue took the notices. */
  add(notices: StockImportNotices): Promise<boolean>;
}

/** Called by an import once what it stored is committed. */
export class StockImportNotifier {
  readonly #sending = new Set<Promise<void>>();

  constructor(
    private readonly deps: {
      readonly emFactory: () => EntityManager;
      readonly queue: StockImportNoticesQueue;
      /** Answers what failed, and never rejects. */
      readonly sendNotices: (notices: StockImportNotices) => Promise<unknown[]>;
      readonly log: Pick<PlatformLogger, 'error'>;
    },
  ) {}

  /**
   * Hands over what the file has to tell; the messages themselves are sent later. Never throws: the
   * quantities are stored, and an import that failed because of a message would be sent again.
   * Without a queue, or when it cannot be reached, this process sends them without being waited for.
   */
  async announce(products: readonly ImportedProduct[], catalog: readonly Thresholds[], importId: string = randomUUID()): Promise<void> {
    const notices = await this.#untold(products, catalog, importId);
    if (!notices) return;
    const sending = this.deps
      .sendNotices(notices)
      .then((failures) => failures.forEach((err) => this.#failed(importId, err)))
      .finally(() => this.#sending.delete(sending));
    this.#sending.add(sending);
  }

  /** Products of which a synchronisation or a released reservation may let an order take more. */
  async announceProducts(productIds: readonly string[]): Promise<void> {
    if (productIds.length === 0) return;
    const told = [...new Set(productIds)].map((productId) => ({ productId, perVariant: false, before: 0, after: 0, warehouses: [], raised: true }));
    await this.announce(told, []);
  }

  /** The notices this process has to send itself; `null` when there are none, or the queue has them. */
  async #untold(products: readonly ImportedProduct[], catalog: readonly Thresholds[], importId: string): Promise<StockImportNotices | null> {
    let notices: StockImportNotices;
    try {
      const fell = products.filter((product) => product.warehouses.some((one) => one.after < one.before)).map((product) => product.productId);
      const stock = await readWarehouseStock(this.deps.emFactory(), { productIds: fell });
      const { lowered, restocked } = noticesOf(products, catalog, stock);
      notices = { importId, lowered, restocked: await this.#awaited(restocked) };
    } catch (err) {
      this.#failed(importId, err);
      return null;
    }
    if (notices.lowered.length === 0 && notices.restocked.length === 0) return null;
    try {
      return (await this.deps.queue.add(notices)) ? null : notices;
    } catch (err) {
      this.deps.log.error({ module: 'inventory', event: 'inventory.stock_import.queue_failed', importId, err }, 'inventory: the queue did not take the messages of a stock import; this process sends them');
      return notices;
    }
  }

  #failed(importId: string, err: unknown): void {
    this.deps.log.error({ module: 'inventory', event: 'inventory.stock_import.notices_failed', importId, err }, 'inventory: the messages of a stock import were not all sent');
  }

  /** Resolves when this process has sent what it is sending; a server that stops waits for it. */
  async settled(): Promise<void> {
    await Promise.all(this.#sending);
  }

  /** Only the products somebody waits for: a file that fills an empty shop is not thousands of questions. */
  async #awaited(restocked: readonly RestockedStock[]): Promise<RestockedStock[]> {
    if (restocked.length === 0) return [];
    const waiting = await withSystemScope('inventory: who waits for the products a stock import brought back', () =>
      this.deps.emFactory().find(
        AvailabilityNotification,
        { productId: { $in: restocked.map((stock) => stock.productId) }, status: 'queued', notifiedAt: null },
        { fields: ['productId'] },
      ),
    );
    const products = new Set(waiting.map((subscription) => subscription.productId));
    return restocked.filter((stock) => products.has(stock.productId));
  }
}

/**
 * Sends the messages in `notices`. One that fails does not hold back the others: the failures are
 * answered at the end, and the queue tries again when there are any. A customer who was told is not
 * waiting any more, so another try tells only the others.
 *
 * Both kinds read the stock again here, outside the import's locks: a quantity that was corrected
 * meanwhile alarms nobody, and nobody is told of a product that is sold out again.
 */
export async function deliverStockImportNotices(
  services: {
    readonly lowStock: Pick<LowStockAlertService, 'sendDigest'>;
    readonly availability: Pick<AvailabilityWorker, 'tellWhoCanOrder'>;
  },
  notices: StockImportNotices,
): Promise<unknown[]> {
  const failures: unknown[] = [];
  const attempt = async (send: () => Promise<unknown>): Promise<void> => {
    try {
      await send();
    } catch (err) {
      failures.push(err);
    }
  };
  await attempt(() => services.lowStock.sendDigest(notices.importId, notices.lowered));
  for (const { productId } of notices.restocked) await attempt(() => services.availability.tellWhoCanOrder(productId));
  return failures;
}
