import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  STOCK_SYNC_MAX_BATCHES,
  STOCK_SYNC_MAX_ITEMS_PER_BATCH,
  STOCK_SYNC_SNAPSHOT_FUTURE_TOLERANCE_MINUTES,
  STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX,
  type CatalogProductReadPort,
  type OrderExternalReferencePort,
  type StartStockSyncRequest,
  type StockSyncBatchResult,
  type StockSyncItem,
  type StockSyncStarted,
  type StockSyncStatus,
  type StockSyncSummary,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { StockSync } from '../entities/stock-sync.entity.js';
import { Warehouse } from '../entities/warehouse.entity.js';
import { adjustedEvent, INVENTORY_ADJUSTED_EVENT, type StockLevelChange } from '../commands/stock-level.commands.js';
import {
  duplicateSkus,
  makeCompleteStockSyncCommand,
  makeExpireStockSyncCommand,
  makeStageStockSyncBatchCommand,
  makeStartStockSyncCommand,
  type StagedItem,
  type StockSyncRefusal,
} from '../commands/stock-sync.commands.js';
import type { LowStockAlertService } from './low-stock-alert-service.js';
import { retireSwitchedProducts } from './retired-variants.js';
import type { StockImportNotifier } from './stock-import-notices.js';

const MINUTE_MS = 60_000;

/**
 * How many `inventory.adjusted.v1` dispatches a completion keeps in flight
 * (`specs/219-erp-stock-sync/` FR-022). Each dispatch runs the event's handlers
 * one after another, and both of today's (back-in-stock, low-stock) query the
 * database; a full synchronisation can change tens of thousands of levels, and
 * starting a dispatch for every one at once queued every request of the
 * instance behind them for the duration.
 */
export const STOCK_SYNC_EVENT_DISPATCH_CONCURRENCY = 4;

/**
 * One `inventory.adjusted.v1` per changed level, naming the run, at most `concurrency`
 * dispatches in flight (FR-022). Each goes through `run`, whose promise settles
 * when that dispatch's handlers have, which is what bounds it — a bare `emit`
 * outside a scope starts the dispatch and returns at once. The bus isolates a
 * handler that throws, and a dispatch that rejects is logged here, so one
 * failure neither stops the rest nor reaches the completion, which has
 * committed. Resolves once every event has been dispatched.
 */
export async function dispatchAdjustedEvents(
  bus: Pick<EventBus, 'emit' | 'run'>,
  changes: readonly StockLevelChange[],
  syncId: string,
  concurrency: number = STOCK_SYNC_EVENT_DISPATCH_CONCURRENCY,
): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < changes.length) {
      const change = changes[next]!;
      next += 1;
      try {
        await bus.run(async () => bus.emit(INVENTORY_ADJUSTED_EVENT, adjustedEvent(change, { syncId }) as never));
      } catch (err) {
        console.warn(
          JSON.stringify({ level: 'warn', msg: 'stock synchronisation event dispatch failed', error: String(err) }),
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), changes.length) }, () => lane()));
}

export interface StockSyncServiceDeps {
  /** Tells whoever waits for a product that it can be ordered again. */
  notifier?: Pick<StockImportNotifier, 'announceProducts'>;
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  /** SKU → product, `catalog`'s answer (`liveOnly`: a deleted product's SKU is unknown). */
  catalogProducts: CatalogProductReadPort;
  /** `orders`' external references, for FR-016. Resolved per use. */
  orderReferences: OrderExternalReferencePort;
  /** `inventory.adjusted.v1`, once per changed level, after the completion committed (FR-022). */
  eventBus?: Pick<EventBus, 'emit' | 'run'>;
  /** One digest of the products the run took to their low-stock threshold (issue #2897). */
  lowStockAlerts?: Pick<LowStockAlertService, 'sendDigest' | 'sendVariantStockReport'>;
  now?: () => Date;
}

/**
 * The full stock synchronisation an ERP pushes (`specs/219-erp-stock-sync/`):
 * start, numbered batches staged in any order, completion that applies them
 * in one transaction. Every write is a Command in `stock-sync.commands.ts`;
 * this class validates, resolves SKUs outside the transaction, turns a
 * Command's answered refusal into the HTTP error after its commit, and shapes
 * the answers.
 *
 * Expiry is evaluated when a session is touched (FR-007): there is no timer
 * and no worker. A session nobody touches after its deadline is expired by
 * the next start of any warehouse, and changes nothing either way, because
 * only a completion of an open session writes stock.
 */
export class StockSyncService {
  private readonly now: () => Date;

  constructor(private readonly deps: StockSyncServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async start(input: StartStockSyncRequest, apiKeyId: string | null): Promise<StockSyncStarted> {
    const now = this.now();
    const snapshotAt = new Date(input.snapshotAt);
    if (snapshotAt.getTime() > now.getTime() + STOCK_SYNC_SNAPSHOT_FUTURE_TOLERANCE_MINUTES * MINUTE_MS) {
      throw new HttpError(
        422,
        ERROR_CODES.STOCK_SYNC_SNAPSHOT_INVALID,
        `snapshotAt lies more than ${STOCK_SYNC_SNAPSHOT_FUTURE_TOLERANCE_MINUTES} minutes in the future; it is when the stock was read.`,
      );
    }
    const { sync, warehouseCode } = await this.deps.commandBus.run(
      makeStartStockSyncCommand({
        syncId: randomUUID(),
        snapshotAt,
        warehouseCode: input.warehouseCode ?? null,
        sourceSystem: input.sourceSystem ?? null,
        apiKeyId,
        now,
      }),
    );
    return {
      syncId: sync.id,
      status: 'open',
      snapshotAt: sync.snapshotAt.toISOString(),
      warehouseCode,
      sourceSystem: sync.sourceSystem ?? null,
      expiresAt: sync.expiresAt.toISOString(),
      maxItemsPerBatch: STOCK_SYNC_MAX_ITEMS_PER_BATCH,
      maxBatches: STOCK_SYNC_MAX_BATCHES,
    };
  }

  async stageBatch(syncId: string, batchNumber: number, items: readonly StockSyncItem[]): Promise<StockSyncBatchResult> {
    if (!isUuidShape(syncId)) throw notFound();
    const seen = new Set<string>();
    const twice: string[] = [];
    for (const item of items) {
      if (seen.has(item.sku)) twice.push(item.sku);
      seen.add(item.sku);
    }
    if (twice.length > 0) throw duplicateSkus(twice);

    // Outside the Command: resolving a SKU is a read of another module.
    const products = await this.deps.catalogProducts.findBySkus([...seen], { liveOnly: true });
    const idBySku = new Map(products.map((product) => [product.sku, product.id]));
    const variantBySku = await this.variantsOf([...seen].filter((sku) => !idBySku.has(sku)));
    const staged: StagedItem[] = items.map((item) => ({
      sku: item.sku,
      // FR-013 — an ERP's available-to-sell goes negative on oversale.
      quantity: Math.max(0, item.quantity),
      productId: idBySku.get(item.sku) ?? variantBySku.get(item.sku)?.productId ?? null,
      variantId: variantBySku.get(item.sku)?.variantId ?? null,
    }));

    const outcome = await this.deps.commandBus.run(
      makeStageStockSyncBatchCommand({ syncId: syncId.toLowerCase(), batchNumber, items: staged, now: this.now() }),
    );
    if ('refused' in outcome) throw notOpen(outcome);

    const unknownSkus = staged.filter((item) => item.productId === null).map((item) => item.sku);
    return {
      syncId: syncId.toLowerCase(),
      batchNumber,
      received: staged.length,
      recognised: staged.length - unknownSkus.length,
      unknownSkus,
    };
  }

  /** Issue #3558 — the SKUs that belong to a variant of a product that is not deleted. */
  private async variantsOf(skus: readonly string[]): Promise<Map<string, { productId: string; variantId: string }>> {
    const variants = skus.length === 0 ? [] : await this.deps.catalogProducts.findVariantsBySkus(skus);
    if (variants.length === 0) return new Map();
    const products = await this.deps.catalogProducts.findByIds([...new Set(variants.map((v) => v.parentProductId))], { liveOnly: true });
    const live = new Set(products.map((product) => product.id));
    return new Map(
      variants.flatMap((v) => (live.has(v.parentProductId) ? [[v.sku, { productId: v.parentProductId, variantId: v.id }]] : [])),
    );
  }

  async complete(syncId: string, batchCount: number, apiKeyId: string | null): Promise<StockSyncSummary> {
    if (!isUuidShape(syncId)) throw notFound();
    const id = syncId.toLowerCase();
    const outcome = await this.deps.commandBus.run(
      makeCompleteStockSyncCommand({
        syncId: id,
        batchCount,
        apiKeyId,
        now: this.now(),
        syncedLines: (system, orderItemIds, notAfter) =>
          this.deps.orderReferences.listItemsSyncedBy(system, orderItemIds, notAfter),
        variantsOfProducts: async (productIds) => {
          const products = await this.deps.catalogProducts.findByIds(productIds);
          const variants = await this.deps.catalogProducts.listVariantsByProductIds(productIds);
          const byProduct = new Map<string, Array<{ id: string; sku: string }>>(products.map((product) => [product.id, []]));
          for (const { id, sku, parentProductId } of variants) byProduct.get(parentProductId)?.push({ id, sku });
          return products.map((product) => ({ productId: product.id, sku: product.sku, variants: byProduct.get(product.id)! }));
        },
      }),
    );
    if (outcome.refused !== undefined) throw notOpen(outcome);
    await retireSwitchedProducts(this.deps.emFactory, this.deps.catalogProducts, outcome.switched);
    const summary = await this.summaryOf(id);
    // After the commit, and not awaited: the answer says the stock is applied,
    // which it is; what the events trigger (back-in-stock e-mails, low-stock
    // alerts) follows, as it does after any stock change.
    if (this.deps.eventBus) void dispatchAdjustedEvents(this.deps.eventBus, outcome.changes, id);
    // The products of which more may be ordered now, once each: whoever waits is told from the queue.
    await this.deps.notifier?.announceProducts([
      ...outcome.changes.filter((change) => change.after > change.before).map((change) => change.productId),
      ...outcome.switched,
      ...outcome.releasedProducts,
    ]);
    const lowered = [...outcome.changes.filter((change) => change.variantId === null), ...outcome.variantTotals].map(
      ({ productId, warehouseId, before, after, ...change }) => ({
        productId,
        before,
        after,
        warehouses: [{ warehouseId, before, after }],
        ...('ofVariants' in change ? { ofVariants: true as const } : {}),
      }),
    );
    this.deps.lowStockAlerts?.sendDigest(id, lowered).catch((err: unknown) => {
      console.warn(
        JSON.stringify({ level: 'warn', msg: 'stock synchronisation low-stock digest failed', syncId: id, error: String(err) }),
      );
    });
    if (!outcome.alreadyCompleted) {
      this.reportVariantStock(summary).catch((err: unknown) => {
        console.warn(
          JSON.stringify({ level: 'warn', msg: 'stock synchronisation variant report failed', syncId: id, error: String(err) }),
        );
      });
    }
    return summary;
  }

  /** Issue #3558 — tells the operator what the run did with variants, unless the warehouse's run before said the same. */
  private async reportVariantStock({ syncId, warehouseCode, variantStock }: StockSyncSummary): Promise<void> {
    if (!variantStock || !this.deps.lowStockAlerts) return;
    const em = this.deps.emFactory();
    const run = await em.findOneOrFail(StockSync, { id: syncId });
    const previous = await em.findOne(
      StockSync,
      { warehouseId: run.warehouseId, status: 'completed', snapshotAt: { $lt: run.snapshotAt } },
      { orderBy: { snapshotAt: 'desc' } },
    );
    await this.deps.lowStockAlerts.sendVariantStockReport(syncId, warehouseCode, variantStock, previous?.variantStock ?? null);
  }

  async status(syncId: string): Promise<StockSyncSummary> {
    if (!isUuidShape(syncId)) throw notFound();
    const id = syncId.toLowerCase();
    const row = await this.deps.emFactory().findOne(StockSync, { id });
    if (!row) throw notFound();
    if (row.status === 'open' && row.expiresAt.getTime() <= this.now().getTime()) {
      await this.deps.commandBus.run(makeExpireStockSyncCommand({ syncId: id, now: this.now() }));
    }
    return this.summaryOf(id);
  }

  /** The last completed synchronisation of any warehouse, or `null` (FR-023). */
  async latestCompleted(): Promise<StockSyncSummary | null> {
    const row = await this.deps.emFactory().findOne(
      StockSync,
      { status: 'completed' },
      { orderBy: { completedAt: 'desc', id: 'desc' } },
    );
    return row ? this.summaryOf(row.id) : null;
  }

  private async summaryOf(syncId: string): Promise<StockSyncSummary> {
    const em = this.deps.emFactory();
    const row = await em.findOne(StockSync, { id: syncId });
    if (!row) throw notFound();
    const warehouse = await em.findOne(Warehouse, { id: row.warehouseId });
    const live = row.status === 'open' ? await liveCounts(em, row.id) : null;
    return {
      syncId: row.id,
      status: row.status,
      snapshotAt: row.snapshotAt.toISOString(),
      warehouseCode: warehouse?.code ?? '',
      sourceSystem: row.sourceSystem ?? null,
      startedAt: row.startedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      receivedBatches: live?.receivedBatches ?? [...row.receivedBatches].sort((a, b) => a - b),
      counts: {
        received: live?.received ?? row.receivedCount,
        recognised: live?.recognised ?? row.recognisedCount,
        unknown: live?.unknown ?? row.unknownCount,
        changed: row.changedCount,
        zeroed: row.zeroedCount,
        releasedAllocations: row.releasedAllocationsCount,
      },
      unknownSkus: live?.unknownSkus ?? row.unknownSkus,
      variantStock: row.variantStock ?? null,
    };
  }
}

/** An open session's counts, from its staged items. */
async function liveCounts(
  em: EntityManager,
  syncId: string,
): Promise<{ receivedBatches: number[]; received: number; recognised: number; unknown: number; unknownSkus: string[] }> {
  // One after the other: three statements on one EntityManager.
  const batches = (await em.execute(
    `select distinct "batch_number" from "stock_sync_items" where "sync_id" = ? order by "batch_number"`,
    [syncId],
  )) as Array<{ batch_number: number }>;
  const counts = (await em.execute(
    `select count(*)::int as "received", count("product_id")::int as "recognised"
       from "stock_sync_items" where "sync_id" = ?`,
    [syncId],
  )) as Array<{ received: number; recognised: number }>;
  const unknown = (await em.execute(
    `select "sku" from "stock_sync_items" where "sync_id" = ? and "product_id" is null
      order by "sku" limit ${STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX}`,
    [syncId],
  )) as Array<{ sku: string }>;
  const received = Number(counts[0]?.received ?? 0);
  const recognised = Number(counts[0]?.recognised ?? 0);
  return {
    receivedBatches: batches.map((b) => Number(b.batch_number)),
    received,
    recognised,
    unknown: received - recognised,
    unknownSkus: unknown.map((u) => u.sku),
  };
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.STOCK_SYNC_NOT_FOUND, 'Stock synchronisation not found.');
}

function notOpen(refusal: StockSyncRefusal): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.STOCK_SYNC_NOT_OPEN,
    `The synchronisation is ${refusal.status}; start a new one.`,
    { status: refusal.status satisfies StockSyncStatus },
  );
}
