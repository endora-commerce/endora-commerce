import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductRecord } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { AvailabilityNotification } from '../entities/availability-notification.entity.js';
import type { AvailabilityWorker } from './availability-worker.js';
import type { LowStockAlertService } from './low-stock-alert-service.js';
import { countedRows, perVariantProducts, type PerVariantSwitch } from './stock-scope.js';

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
  /** The variants with a stock of their own that had none and have some now. */
  variantsBack: string[];
}

/** Who can be told that a product is back: whoever waits for one variant, for no particular one, or for any. */
export interface RestockedStock {
  productId: string;
  variantId: string | null;
  everyVariant?: true;
}

export interface StockImportNotices {
  /** The file. Its low-stock message carries the id. */
  importId: string;
  lowered: Array<{ productId: string; before: number; after: number; ofVariants?: true }>;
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
  const sums = (await em.execute(
    `select product_id, variant_id, sum(on_hand) as on_hand from stock_levels sl
      where ${countedRows('sl')} and product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)
      group by product_id, variant_id`,
    [JSON.stringify(productIds)],
  )) as Array<{ product_id: string; variant_id: string | null; on_hand: string }>;

  const total = new Map<string, number>();
  const ofVariant = new Map<string, number>();
  for (const row of sums) {
    total.set(row.product_id, (total.get(row.product_id) ?? 0) + Number(row.on_hand));
    if (row.variant_id !== null) ofVariant.set(row.variant_id, Number(row.on_hand));
  }
  const delta = new Map<string, number>();
  const variants = new Map<string, Map<string, number>>();
  for (const { productId, variantId, before, after } of changed) {
    // A quantity that counts nowhere changes no total: the product's own once it counts per variant.
    if (perVariant.has(productId) !== (variantId !== null)) continue;
    delta.set(productId, (delta.get(productId) ?? 0) + after - before);
    if (variantId === null) continue;
    const own = variants.get(productId) ?? new Map<string, number>();
    own.set(variantId, (own.get(variantId) ?? 0) + after - before);
    variants.set(productId, own);
  }
  return productIds.map((productId) => {
    const after = total.get(productId) ?? 0;
    return {
      productId,
      perVariant: perVariant.has(productId),
      before: countedBefore.get(productId) ?? after - (delta.get(productId) ?? 0),
      after,
      variantsBack: [...(variants.get(productId) ?? [])]
        .filter(([variantId, change]) => (ofVariant.get(variantId) ?? 0) > 0 && (ofVariant.get(variantId) ?? 0) - change <= 0)
        .map(([variantId]) => variantId),
    };
  });
}

type Thresholds = Pick<CatalogProductRecord, 'id' | 'manageStock' | 'lowStockThreshold'>;

/** The products of a file that reached their low-stock threshold, and the stock that is back. */
export function noticesOf(products: readonly ImportedProduct[], catalog: readonly Thresholds[]): Omit<StockImportNotices, 'importId'> {
  const thresholds = new Map(catalog.map((product) => [product.id, product.manageStock ? product.lowStockThreshold : null]));
  const notices: Omit<StockImportNotices, 'importId'> = { lowered: [], restocked: [] };
  for (const { productId, perVariant, before, after, variantsBack } of products) {
    const threshold = thresholds.get(productId) ?? null;
    if (threshold !== null && before > threshold && after <= threshold) {
      notices.lowered.push({ productId, before, after, ...(perVariant ? { ofVariants: true as const } : {}) });
    }
    for (const variantId of variantsBack) notices.restocked.push({ productId, variantId });
    if (before <= 0 && after > 0) {
      notices.restocked.push({ productId, variantId: null, ...(perVariant ? {} : { everyVariant: true as const }) });
    }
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

  /** The notices this process has to send itself; `null` when there are none, or the queue has them. */
  async #untold(products: readonly ImportedProduct[], catalog: readonly Thresholds[], importId: string): Promise<StockImportNotices | null> {
    let notices: StockImportNotices;
    try {
      const { lowered, restocked } = noticesOf(products, catalog);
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
        { productId: { $in: [...new Set(restocked.map((stock) => stock.productId))] }, status: 'queued', notifiedAt: null },
        { fields: ['productId', 'variantId'] },
      ),
    );
    const products = new Set(waiting.map((subscription) => subscription.productId));
    const exact = new Set(waiting.map((subscription) => `${subscription.productId}|${subscription.variantId ?? ''}`));
    return restocked.filter((stock) =>
      stock.everyVariant ? products.has(stock.productId) : exact.has(`${stock.productId}|${stock.variantId ?? ''}`),
    );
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
    readonly availability: Pick<AvailabilityWorker, 'handleRestocked'>;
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
  for (const stock of notices.restocked) await attempt(() => services.availability.handleRestocked(stock));
  return failures;
}
