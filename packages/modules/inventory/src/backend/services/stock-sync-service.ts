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
import { adjustedEvent, INVENTORY_ADJUSTED_EVENT } from '../commands/stock-level.commands.js';
import {
  duplicateSkus,
  makeCompleteStockSyncCommand,
  makeExpireStockSyncCommand,
  makeStageStockSyncBatchCommand,
  makeStartStockSyncCommand,
  type StagedItem,
  type StockSyncRefusal,
} from '../commands/stock-sync.commands.js';

const MINUTE_MS = 60_000;

export interface StockSyncServiceDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  /** SKU → product, `catalog`'s answer (`liveOnly`: a deleted product's SKU is unknown). */
  catalogProducts: CatalogProductReadPort;
  /** `orders`' external references, for FR-016. Resolved per use. */
  orderReferences: OrderExternalReferencePort;
  /** `inventory.adjusted.v1`, once per changed level, after the completion committed (FR-022). */
  eventBus?: Pick<EventBus, 'emit'>;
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
    const staged: StagedItem[] = items.map((item) => ({
      sku: item.sku,
      // FR-013 — an ERP's available-to-sell goes negative on oversale.
      quantity: Math.max(0, item.quantity),
      productId: idBySku.get(item.sku) ?? null,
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
      }),
    );
    if (outcome.refused !== undefined) throw notOpen(outcome);
    // The summary is read before the events go out: their handlers (back-in-stock,
    // low-stock) query per level, and a few thousand of them would queue the read
    // behind themselves.
    const summary = await this.summaryOf(id);
    for (const change of outcome.changes) {
      this.deps.eventBus?.emit(INVENTORY_ADJUSTED_EVENT, adjustedEvent(change) as never);
    }
    return summary;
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
