import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type {
  InventoryReservationApplyPort,
  SentStockSettlementMove,
  SentStockSettlementOrder,
  SentStockSettlementOutcome,
  SentStockSettlementProduct,
  SentStockSettlementReason,
} from '@endora-commerce/mod-inventory/ports';
import {
  makeAbandonStockSettlementCommand,
  makeConfirmStockSettlementItemsCommand,
  makeFinishStockSettlementPreviewCommand,
  makeRecordStockSettlementProgressCommand,
  makeRecordStockSettlementBatchCommand,
  makeStartStockSettlementCommand,
  StockSettlementOpenError,
} from '../commands/order-stock-settlement.commands.js';
import {
  OPEN_STOCK_SETTLEMENT_STATUSES,
  OrderStockSettlement,
  type OrderStockSettlementStatus,
  type OrderStockSettlementTotals,
} from '../entities/order-stock-settlement.entity.js';
import { describeSettlementOrders, group, settlementUpperBound, type SelectedOrder } from './stock-settlement-orders.js';
import type { OrderTransitionHistoryReader } from './order-transition-history.js';
import type { OrderStockSettings } from './order-stock-settings.js';

/**
 * Issue #3898, part 1 — preparing the stored preview of settling the stock of orders sent without
 * their pieces being taken off, and abandoning it. **The operator starts it**: nothing here runs at
 * start-up or when a setting changes.
 *
 * **`orders` drives, `inventory` classifies** (design §2). This module owns the selection and when
 * each order was sent (`domain/sent-moment.ts`: `sent_at` when it is set and the order was sent once,
 * else the audit log). The selection is **per allocation**: every open allocation of an order in a
 * sent status, in allocation id order. An allocation a completed `stock.consume` took is no longer
 * open, so a partly consumed order is selected for its open lines only and a consumed one not at
 * all; that is `inventory`'s read, as the allocations are its rows. An order sent while the switch
 * was off has `sent_at` and still holds its pieces: it is selected. An order whose `stock.consume` is
 * still owed is left out: the follow-up is in charge of it.
 *
 * **In batches**, as an apply runs: up to {@link ORDERS_PER_BATCH} orders or {@link LINES_PER_BATCH}
 * order lines each, in order id order. A batch is read and classified outside any transaction, one
 * statement at a time, then recorded by a short Command under the settlement's row lock, which also
 * moves its cursor; the last step applies rule 5 over every item and writes the totals. So no
 * transaction holds every item, and one connection at a time is in use.
 *
 * **A preview that broke off resumes.** A settlement still `previewing` — broken off, or being built
 * by another run — is not a refusal: running the preview again carries on from its cursor. Two runs
 * at once share the batches, since a batch whose cursor moved meanwhile records nothing; and
 * `--abandon` closes it, which every later batch sees under the lock.
 *
 * **It refuses** while `orders.stock.consume_on_sent` is off — sent orders keep their stock then, so
 * there is nothing to settle — and while `inventory` is off, before its port is touched: at the
 * start, and before every batch, leaving a preview being built to resume. And while a settlement is
 * `previewed` or `applying`, since one open is the most there may be.
 *
 * Callers establish a system scope: this reads every organization's orders, and `CommandBus.run`
 * refuses to run without a tenant context.
 */

/** Orders per batch, as an apply's batch takes them. */
const ORDERS_PER_BATCH = 200;
/** Order lines per batch: a batch ends at the order that would take it past this, never before its first. */
const LINES_PER_BATCH = 2000;

/**
 * Why a preview or an apply did not run, or stopped. A switch that is off refuses; for an apply that
 * had started it pauses it, before its next batch (`paused`), and running the apply again carries on.
 */
export type StockSettlementRefusal =
  | { readonly refused: 'consume_on_sent_off'; readonly settlementId?: string; readonly paused?: true }
  | { readonly refused: 'inventory_off'; readonly settlementId?: string; readonly paused?: true }
  | { readonly refused: 'not_previewed'; readonly settlementId: string; readonly status: OrderStockSettlementStatus | null }
  | { readonly refused: 'settlement_open'; readonly settlementId: string; readonly status: OrderStockSettlementStatus }
  | { readonly refused: 'not_open'; readonly settlementId: string | null }
  | { readonly refused: 'abandoned'; readonly settlementId: string };

/** One allocation the preview lists for the operator to decide on. */
export interface ListedSettlementItem {
  readonly orderBusinessId: string;
  readonly orderId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly warehouseId: string;
  readonly units: number;
  readonly reason: SentStockSettlementReason;
}

export interface StockSettlementPreview {
  readonly settlementId: string;
  readonly asOf: Date;
  readonly orders: number;
  readonly totals: OrderStockSettlementTotals['byOutcome'];
  readonly products: readonly SentStockSettlementProduct[];
  readonly listed: readonly ListedSettlementItem[];
}

export interface OrderStockSettlementPreviewDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly history: OrderTransitionHistoryReader;
  readonly stockSettings: OrderStockSettings;
  readonly isPresent: (moduleId: string) => boolean;
  /** An accessor, so the gated port is not resolved until presence has answered yes. */
  readonly reservationApply: () => Pick<InventoryReservationApplyPort, 'classifySentBeforeUpgrade' | 'totalSentBeforeUpgrade'>;
  /** The size of a batch; {@link ORDERS_PER_BATCH} orders and {@link LINES_PER_BATCH} lines unless given. */
  readonly batch?: { readonly orders: number; readonly lines: number };
}

/** Why nothing may be settled now — the switch or `inventory` off — or `null`. */
export async function switchRefusal(
  deps: Pick<OrderStockSettlementPreviewDeps, 'stockSettings' | 'isPresent'>,
): Promise<{ readonly refused: 'consume_on_sent_off' } | { readonly refused: 'inventory_off' } | null> {
  if (!(await deps.stockSettings.consumeOnSent())) return { refused: 'consume_on_sent_off' };
  if (!deps.isPresent('inventory')) return { refused: 'inventory_off' };
  return null;
}

export class OrderStockSettlementPreviewService {
  constructor(private readonly deps: OrderStockSettlementPreviewDeps) {}

  /** Why a preview cannot be built now, or `null` when it can. */
  private refusal(): Promise<StockSettlementRefusal | null> {
    return switchRefusal(this.deps);
  }

  /** The open settlement, if there is one. */
  async openSettlement(): Promise<{ id: string; status: OrderStockSettlementStatus } | null> {
    const open = await this.deps
      .emFactory()
      .findOne(OrderStockSettlement, { status: { $in: [...OPEN_STOCK_SETTLEMENT_STATUSES] } }, { refresh: true });
    return open ? { id: open.id, status: open.status } : null;
  }

  /**
   * Prepares and stores a preview, or carries on with one still `previewing`: a `previewed`
   * settlement, its items and its totals. Writes no stock. Refused while the switch or `inventory` is
   * off, or while a settlement is `previewed` or `applying`.
   */
  async preview(options: { createdBy?: string | null } = {}): Promise<StockSettlementPreview | StockSettlementRefusal> {
    const opened = await this.open(options);
    if ('refused' in opened) return opened;
    return this.build(opened.settlementId);
  }

  /**
   * Opens a preview without building it — the screen's start, whose batches a queued job then builds
   * with {@link preview}: a new settlement in `previewing`, or the one still `previewing`. Refused as
   * {@link preview} is.
   */
  async open(
    options: { createdBy?: string | null; continues?: string } = {},
  ): Promise<{ settlementId: string; status: 'previewing' } | StockSettlementRefusal> {
    const refused = await this.refusal();
    if (refused) return refused;
    let open = await this.openSettlement();
    if (options.continues !== undefined) {
      // Issue #3997 — *Continue preparing* carries on the preview on screen, and only that one: one
      // abandoned or finished meanwhile is not replaced by a new settlement with a new day.
      if (!open) return { refused: 'not_open', settlementId: options.continues };
      if (open.id !== options.continues.toLowerCase() || open.status !== 'previewing') {
        return { refused: 'settlement_open', settlementId: open.id, status: open.status };
      }
      return { settlementId: open.id, status: 'previewing' };
    }
    if (!open) {
      const settlementId = randomUUID();
      try {
        await this.deps.commandBus.run(makeStartStockSettlementCommand({ settlementId, asOf: new Date(), createdBy: options.createdBy ?? null }));
        open = { id: settlementId, status: 'previewing' };
      } catch (error) {
        // Another preview opened between the read above and this one's insert: the index refused it.
        const lost =
          error instanceof StockSettlementOpenError ||
          (error instanceof Error && error.message.includes('order_stock_settlements_one_open'));
        if (!lost) throw error;
        open = await this.openSettlement();
        if (!open) throw error;
      }
    }
    if (open.status !== 'previewing') return { refused: 'settlement_open', settlementId: open.id, status: open.status };
    return { settlementId: open.id, status: 'previewing' };
  }

  /**
   * "On hand is now the shelf count: free the reservation", for listed items of the `previewed`
   * settlement (`makeConfirmStockSettlementItemsCommand`). Refused while the switch or `inventory` is
   * off, and for a settlement that is not `previewed`.
   */
  async confirm(settlementId: string, itemIds: readonly string[]): Promise<{ confirmed: number } | StockSettlementRefusal> {
    const refused = await this.refusal();
    if (refused) return refused;
    const port = this.deps.reservationApply();
    const confirmed = await this.deps.commandBus.run(
      makeConfirmStockSettlementItemsCommand({
        settlementId,
        itemIds,
        total: async (moves) =>
          (
            await port.totalSentBeforeUpgrade(this.deps.emFactory(), {
              moves: moves.map((row) => ({
                productId: row.product_id,
                countedLevelId: row.counted_level_id,
                reservedLevelId: row.reserved_level_id,
                outcome: row.outcome,
                units: Number(row.units),
              })),
            })
          ).products,
      }),
    );
    return 'recorded' in confirmed ? { refused: 'not_previewed', settlementId, status: confirmed.status } : confirmed;
  }

  /**
   * Abandons the open preview — the one named, or whichever is open — so that another can be
   * prepared. A settlement being applied, finished or already abandoned is not open to it.
   */
  async abandon(settlementId: string | null): Promise<{ settlementId: string } | StockSettlementRefusal> {
    const target = settlementId ?? (await this.openSettlement())?.id ?? null;
    if (target === null) return { refused: 'not_open', settlementId: null };
    const abandoned = await this.deps.commandBus.run(makeAbandonStockSettlementCommand(target));
    return abandoned ?? { refused: 'not_open', settlementId: target };
  }

  /** Records batch after batch from the settlement's cursor, then finishes it. */
  private async build(settlementId: string): Promise<StockSettlementPreview | StockSettlementRefusal> {
    const sentCodes = await this.deps.stockSettings.sentStatusCodes();
    let upperBound: Date | null = null;
    for (;;) {
      const refused = await this.refusal();
      if (refused) return refused;
      const em = this.deps.emFactory();
      const settlement = await em.findOne(OrderStockSettlement, { id: settlementId }, { refresh: true });
      if (!settlement || settlement.status === 'abandoned') return { refused: 'abandoned', settlementId };
      if (settlement.status !== 'previewing') return this.stored(em, settlement);
      upperBound ??= await settlementUpperBound(em, settlement.asOf);

      const after = settlement.previewCursor ?? null;
      const batch = await this.nextBatch(em, sentCodes, after, upperBound);
      const port = this.deps.reservationApply();
      if (batch.cursor === null) {
        // Issue #3964 — the totals read every item and write nothing until the finish: they start from a
        // moment recorded now, so that long totals are not taken for a stall.
        await this.deps.commandBus.run(makeRecordStockSettlementProgressCommand(settlementId, 'previewing'));
        const total = await port.totalSentBeforeUpgrade(em, { moves: await this.movesOf(em, settlementId) });
        // Recorded or not — another run may have finished it, or recorded a batch meanwhile — the
        // settlement is read again.
        await this.deps.commandBus.run(
          makeFinishStockSettlementPreviewCommand({ settlementId, cursor: after, shortLevelIds: total.shortLevelIds, products: total.products }),
        );
        continue;
      }
      const { items } = batch.orders.length > 0 ? await port.classifySentBeforeUpgrade(em, { orders: batch.orders, runKey: settlementId }) : { items: [] };
      await this.deps.commandBus.run(makeRecordStockSettlementBatchCommand({ settlementId, after, cursor: batch.cursor, items }));
    }
  }

  /**
   * The next batch after `after`: the orders with their lines, the systems that confirmed them and
   * when each was sent, and the last order the batch covers — `null` when there is none left. Orders
   * without lines are covered and left out: they hold no allocation.
   */
  private async nextBatch(
    em: EntityManager,
    sentCodes: ReadonlySet<string>,
    after: string | null,
    upperBound: Date,
  ): Promise<{ orders: SentStockSettlementOrder[]; cursor: string | null }> {
    const page = await em.execute<SelectedOrder[]>(
      `select o."id", o."business_id", o."sent_at", o."placed_at", o."created_at", o."completed_at" from "orders" o
        where o."status" in (select jsonb_array_elements_text(?::jsonb)) and (?::uuid is null or o."id" > ?::uuid)
          and not exists (
            select 1 from "order_transition_effects" e
             where e."order_id" = o."id" and e."effect" = 'stock.consume' and e."completed_at" is null)
        order by o."id" limit ?`,
      [JSON.stringify([...sentCodes]), after, after, this.deps.batch?.orders ?? ORDERS_PER_BATCH],
    );
    if (page.length === 0) return { orders: [], cursor: null };

    const lines = await em.execute<Array<{ id: string; order_id: string; product_id: string; variant_id: string | null }>>(
      `select "id", "order_id", "product_id", "variant_id" from "order_items"
        where "order_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) order by "id"`,
      [JSON.stringify(page.map((order) => order.id))],
    );
    const linesOf = group(lines, (line) => line.order_id);
    // The batch ends before the order that would take it past the line limit, never before its first.
    const covered: SelectedOrder[] = [];
    let count = 0;
    for (const order of page) {
      const own = linesOf.get(order.id.toLowerCase())?.length ?? 0;
      if (covered.length > 0 && count + own > (this.deps.batch?.lines ?? LINES_PER_BATCH)) break;
      covered.push(order);
      count += own;
    }
    const selected = covered.filter((order) => (linesOf.get(order.id.toLowerCase())?.length ?? 0) > 0);
    const cursor = covered[covered.length - 1]!.id;
    if (selected.length === 0) return { orders: [], cursor };

    const orders = await describeSettlementOrders(this.deps.history, em, selected, linesOf, sentCodes, upperBound);
    return { orders, cursor };
  }

  /** The settlement's items as the totals read them: pieces summed per product, row pair and outcome. */
  private async movesOf(em: EntityManager, settlementId: string): Promise<SentStockSettlementMove[]> {
    const rows = await em.execute<
      Array<{ product_id: string; counted_level_id: string | null; reserved_level_id: string | null; outcome: SentStockSettlementOutcome; units: number }>
    >(
      `select "product_id", "counted_level_id", "reserved_level_id", "outcome", sum("units")::int as "units"
         from "order_stock_settlement_items" where "settlement_id" = ?
        group by "product_id", "counted_level_id", "reserved_level_id", "outcome"`,
      [settlementId],
    );
    return rows.map((row) => ({
      productId: row.product_id,
      countedLevelId: row.counted_level_id,
      reservedLevelId: row.reserved_level_id,
      outcome: row.outcome,
      units: Number(row.units),
    }));
  }

  /** A finished preview as it is stored: its totals, and the allocations it lists, with their orders. */
  private async stored(em: EntityManager, settlement: OrderStockSettlement): Promise<StockSettlementPreview> {
    const totals = settlement.totals as OrderStockSettlementTotals;
    const listed = await em.execute<
      Array<{ business_id: string | null; order_id: string; product_id: string; variant_id: string | null; warehouse_id: string; units: number; reason: SentStockSettlementReason }>
    >(
      `select o."business_id", i."order_id", i."product_id", i."variant_id", i."warehouse_id", i."units", i."reason"
         from "order_stock_settlement_items" i left join "orders" o on o."id" = i."order_id"
        where i."settlement_id" = ? and i."outcome" = 'listed' order by i."allocation_id"`,
      [settlement.id],
    );
    return {
      settlementId: settlement.id,
      asOf: settlement.asOf,
      orders: totals.orders,
      totals: totals.byOutcome,
      products: totals.products,
      listed: listed.map((row) => ({
        orderBusinessId: row.business_id ?? row.order_id,
        orderId: row.order_id,
        productId: row.product_id,
        variantId: row.variant_id,
        warehouseId: row.warehouse_id,
        units: Number(row.units),
        reason: row.reason,
      })),
    };
  }

}
