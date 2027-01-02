import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import {
  makeApplyStockSettlementBatchCommand,
  makeClearStockSettlementErrorCommand,
  makeRecordStockSettlementProgressCommand,
  makeFinishStockSettlementApplyCommand,
  makeRecordStockSettlementErrorCommand,
  makeAnnounceStockSettlementCommand,
  makeStartStockSettlementApplyCommand,
} from '../commands/order-stock-settlement.commands.js';
import {
  OrderStockSettlement,
  type OrderStockSettlementTotals,
  type StockSettlementCount,
  type StockSettlementProductChange,
} from '../entities/order-stock-settlement.entity.js';
import { switchRefusal, type StockSettlementRefusal } from './order-stock-settlement-preview-service.js';
import { settlementUpperBound } from './stock-settlement-orders.js';
import type { OrderTransitionHistoryReader } from './order-transition-history.js';
import type { OrderStockSettings } from './order-stock-settings.js';

/**
 * Issue #3898, part 2 — applying a stored settlement of sent orders: it executes exactly the stored
 * preview, and nothing else. **The operator starts it**, from the CLI (`--apply`, inline) or the
 * screen (the `orders.stock_settlement` queue); both run this.
 *
 * **In batches**, each its own transaction (`makeApplyStockSettlementBatchCommand`): up to
 * {@link ORDERS_PER_BATCH} orders or {@link ALLOCATIONS_PER_BATCH} stored items, in order id order,
 * taken from the items still `pending`. Under the locks `inventory` classifies again and writes only
 * what it finds; what differs from the preview is left and marked `changed_since_preview`, and the
 * totals keep what was written.
 *
 * **Never twice.** An item leaves `pending` in the transaction that writes its stock; an allocation
 * is re-read under its lock, and a consume and a free both end it; one settlement is open at a time.
 * So running the apply again — after a failed batch, which rolled back whole, or a pause — carries on
 * with what is left, and running it on a finished settlement changes nothing.
 *
 * **It refuses** while `orders.stock.consume_on_sent` or `inventory` is off, and **pauses** before the
 * next batch when either turns off during a run: the settlement stays `applying`.
 *
 * **At the finish, one digest**: `inventory` tells which products the settlement took to their
 * low-stock threshold, once — `digest_sent_at` is stamped after it, and its message id is the
 * settlement's. It is sent under the settlement's lock in the transaction that stamps it, so two runs
 * at once send it once. No event per product. And
 * whoever waits for a product the settlement made orderable again is told, once per product, as a
 * cancellation's release tells them.
 *
 * Callers establish a system scope, as for the preview.
 */

/** Orders per batch. */
const ORDERS_PER_BATCH = 200;
/** Stored items per batch: a batch ends at the order that would take it past this, never before its first. */
const ALLOCATIONS_PER_BATCH = 2000;

const COUNTED: ReadonlyArray<'consume' | 'free'> = ['consume', 'free'];

/** What an apply wrote, as the CLI prints it and the screen shows it. */
export interface StockSettlementApplied {
  readonly settlementId: string;
  readonly status: 'finished';
  readonly done: Readonly<Record<'consume' | 'free', StockSettlementCount>>;
  readonly changedSincePreview: StockSettlementCount;
  readonly skipped: StockSettlementCount;
  readonly deltaByOutcome: Readonly<Record<'consume' | 'free', StockSettlementCount>>;
  readonly differsFromPreview: boolean;
  /** Per product, ascending by id. */
  readonly products: readonly StockSettlementProductChange[];
  /** Whether the digest went out — by this run or an earlier one. */
  readonly digestSent: boolean;
}

export interface OrderStockSettlementApplyDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly history: OrderTransitionHistoryReader;
  readonly stockSettings: OrderStockSettings;
  readonly isPresent: (moduleId: string) => boolean;
  /** An accessor, so the gated port is not resolved until presence has answered yes. */
  readonly reservationApply: () => Pick<InventoryReservationApplyPort, 'settleSentBeforeUpgrade' | 'announceSettled' | 'announceRelease'>;
  /** The size of a batch; {@link ORDERS_PER_BATCH} orders and {@link ALLOCATIONS_PER_BATCH} items unless given. */
  readonly batch?: { readonly orders: number; readonly allocations: number };
}

export class OrderStockSettlementApplyService {
  constructor(private readonly deps: OrderStockSettlementApplyDeps) {}

  /**
   * Starts applying `settlementId` without running a batch — the screen's start, whose batches a queued
   * job then runs with {@link apply}. A settlement already `applying` is answered as it is. Refused as
   * {@link apply} is.
   */
  async begin(settlementId: string): Promise<{ settlementId: string; status: 'applying' } | StockSettlementRefusal> {
    const first = await this.read(this.deps.emFactory(), settlementId);
    if (!first) return { refused: 'not_previewed', settlementId, status: null };
    if (first.status !== 'previewed' && first.status !== 'applying') return { refused: 'not_previewed', settlementId, status: first.status };
    const refused = await switchRefusal(this.deps);
    if (refused) return first.status === 'applying' ? { ...refused, settlementId, paused: true } : { ...refused, settlementId };
    if (first.status === 'previewed') {
      const started = await this.deps.commandBus.run(makeStartStockSettlementApplyCommand(settlementId));
      if ('recorded' in started && started.status !== 'applying') return { refused: 'not_previewed', settlementId, status: started.status };
    }
    return { settlementId, status: 'applying' };
  }

  /** Applies `settlementId`, or carries on with it; a finished one is answered as it was written. */
  async apply(settlementId: string): Promise<StockSettlementApplied | StockSettlementRefusal> {
    const first = await this.read(this.deps.emFactory(), settlementId);
    if (!first) return { refused: 'not_previewed', settlementId, status: null };
    if (first.status === 'finished') return this.announce(settlementId);
    if (first.status !== 'previewed' && first.status !== 'applying') return { refused: 'not_previewed', settlementId, status: first.status };

    const refused = await switchRefusal(this.deps);
    if (refused) return first.status === 'applying' ? { ...refused, settlementId, paused: true } : { ...refused, settlementId };
    if (first.status === 'previewed') {
      const started = await this.deps.commandBus.run(makeStartStockSettlementApplyCommand(settlementId));
      // Another run started it, or it was abandoned, meanwhile: read again below.
      if ('recorded' in started && started.status !== 'applying') {
        return started.status === 'finished' ? this.announce(settlementId) : { refused: 'not_previewed', settlementId, status: started.status };
      }
    } else if (first.lastError) {
      // Issue #3964 — this run carries on after a failed batch: the failure is no longer what the
      // screen shows. Cleared here, by the run, so that a start whose job was never queued keeps it;
      // and only while it is the failure read, so that one a run still alive recorded since is kept.
      await this.deps.commandBus.run(makeClearStockSettlementErrorCommand(settlementId, first.lastError));
    }

    const sentCodes = await this.deps.stockSettings.sentStatusCodes();
    const upperBound = await settlementUpperBound(this.deps.emFactory(), first.asOf);
    for (;;) {
      const paused = await switchRefusal(this.deps);
      if (paused) return { ...paused, settlementId, paused: true };
      const em = this.deps.emFactory();
      const settlement = await this.read(em, settlementId);
      if (!settlement || settlement.status !== 'applying') break;

      const orderIds = await this.nextBatch(em, settlementId);
      if (orderIds.length === 0) {
        // Issue #3964 — the finish counts every item and writes only at its end: it starts from a moment
        // recorded now, so that a long finish is not taken for a stall.
        await this.deps.commandBus.run(makeRecordStockSettlementProgressCommand(settlementId, 'applying'));
        await this.deps.commandBus.run(makeFinishStockSettlementApplyCommand(settlementId));
        continue;
      }
      try {
        // The orders are described inside the batch, after their locks.
        await this.deps.commandBus.run(
          makeApplyStockSettlementBatchCommand({
            settlementId,
            orderIds,
            sentCodes,
            upperBound,
            history: this.deps.history,
            port: this.deps.reservationApply(),
          }),
        );
      } catch (error) {
        // The batch rolled back whole; the next run carries on from it.
        await this.deps.commandBus.run(makeRecordStockSettlementErrorCommand(settlementId, error instanceof Error ? error.message : String(error)));
        throw error;
      }
    }
    return this.announce(settlementId);
  }

  /** The next batch: the orders with stored items still `pending`, in order id order. */
  private async nextBatch(em: EntityManager, settlementId: string): Promise<string[]> {
    const rows = await em.execute<Array<{ order_id: string; items: number }>>(
      `select "order_id", count(*)::int as "items" from "order_stock_settlement_items"
        where "settlement_id" = ? and "state" = 'pending' group by "order_id" order by "order_id" limit ?`,
      [settlementId, this.deps.batch?.orders ?? ORDERS_PER_BATCH],
    );
    const limit = this.deps.batch?.allocations ?? ALLOCATIONS_PER_BATCH;
    const batch: string[] = [];
    let count = 0;
    for (const row of rows) {
      if (batch.length > 0 && count + Number(row.items) > limit) break;
      batch.push(row.order_id);
      count += Number(row.items);
    }
    return batch;
  }

  /** A finished settlement as written; its digest sent first, when it has not been. */
  private async announce(settlementId: string): Promise<StockSettlementApplied | StockSettlementRefusal> {
    let settlement = await this.read(this.deps.emFactory(), settlementId);
    if (!settlement) return { refused: 'not_previewed', settlementId, status: null };
    if (settlement.status !== 'finished') return { refused: 'not_previewed', settlementId, status: settlement.status };
    const applied = (settlement.totals as OrderStockSettlementTotals).applied!;
    const products = Object.values(applied.products).sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0));
    if (!settlement.digestSentAt && this.deps.isPresent('inventory')) {
      const port = this.deps.reservationApply();
      const orderable = products.filter((product) => product.orderableAdded > 0).map((product) => product.productId);
      await this.deps.commandBus.run(
        makeAnnounceStockSettlementCommand(settlementId, async () => {
          await port.announceSettled(this.deps.emFactory(), {
            settlementId,
            changes: products.map((product) => ({ productId: product.productId, onHandTaken: product.onHandTaken })),
          });
          // A free raises what can be ordered, as a cancellation's release does: whoever waits for the
          // product is told, once per product for the whole settlement.
          if (orderable.length > 0) await port.announceRelease({ productIds: orderable });
        }),
      );
      settlement = (await this.read(this.deps.emFactory(), settlementId))!;
    }
    return {
      settlementId,
      status: 'finished',
      done: applied.done,
      changedSincePreview: applied.changedSincePreview,
      skipped: applied.skipped,
      deltaByOutcome:
        applied.deltaByOutcome ?? (Object.fromEntries(COUNTED.map((outcome) => [outcome, { allocations: 0, units: 0 }])) as Record<'consume' | 'free', StockSettlementCount>),
      differsFromPreview: applied.differsFromPreview ?? false,
      products,
      digestSent: settlement.digestSentAt != null,
    };
  }

  private read(em: EntityManager, settlementId: string): Promise<OrderStockSettlement | null> {
    return em.findOne(OrderStockSettlement, { id: settlementId }, { refresh: true });
  }
}
