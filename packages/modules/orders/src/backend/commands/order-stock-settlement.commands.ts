import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type {
  SentStockSettlementItem,
  SentStockSettlementOutcome,
  SentStockSettlementProduct,
} from '@endora-commerce/mod-inventory/ports';
import {
  OPEN_STOCK_SETTLEMENT_STATUSES,
  OrderStockSettlement,
  type OrderStockSettlementStatus,
  type OrderStockSettlementTotals,
} from '../entities/order-stock-settlement.entity.js';
import { OrderStockSettlementItem } from '../entities/order-stock-settlement-item.entity.js';

/**
 * Issue #3898 — the Commands of a settlement's preview: starting it, recording one batch of it,
 * finishing it, and abandoning it. All write this module's settlement tables only; none writes stock.
 *
 * **A preview is built in batches**, each its own short transaction, so that no transaction holds
 * every item and a preview that broke off resumes. Starting writes the settlement in `previewing`;
 * each batch, under the settlement's row lock, records its items and moves `preview_cursor` past its
 * last order — refusing, and recording nothing, when the cursor moved meanwhile, which is how two
 * runs of one preview never record a batch twice; finishing, under the same lock, applies rule 5 to
 * the stored items, writes the totals and moves it to `previewed`.
 *
 * **One audit entry per preview**, `order.stock_settlement.preview`, at its finish: starting and the
 * batches build what that entry records, as the steps of one Command would. A preview that is
 * abandoned before it finished has the abandon's entry.
 *
 * The audit entries record the settlement's id, its status and counts of allocations — never pieces,
 * and nothing of the orders it names (`audit-state.md`): a settlement is global, but it is written
 * about tenant-scoped orders.
 */
export const STOCK_SETTLEMENT_PREVIEW_ACTION = 'order.stock_settlement.preview';
export const STOCK_SETTLEMENT_ABANDON_ACTION = 'order.stock_settlement.abandon';
export const STOCK_SETTLEMENT_OBJECT_TYPE = 'order_stock_settlement';

const OUTCOMES: readonly SentStockSettlementOutcome[] = ['consume', 'free', 'left_to_run', 'listed'];

/** A settlement is open already: only one may be. Thrown inside the Command, so nothing is written. */
export class StockSettlementOpenError extends Error {
  constructor(
    readonly settlementId: string,
    readonly status: OrderStockSettlementStatus,
  ) {
    super(`Stock settlement ${settlementId} is open (${status}); only one may be open at a time.`);
    this.name = 'StockSettlementOpenError';
  }
}

/** Locks the settlement's row for the rest of the transaction, and reads it as it stands. */
async function lockSettlement(em: EntityManager, settlementId: string): Promise<OrderStockSettlement | null> {
  return em.findOne(OrderStockSettlement, { id: settlementId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
}

/**
 * Starts a preview: a settlement in `previewing`, with no items yet. A settlement already open
 * refuses it ({@link StockSettlementOpenError}); one opened meanwhile is refused by the unique partial
 * index at the flush.
 */
export function makeStartStockSettlementCommand(input: {
  readonly settlementId: string;
  readonly asOf: Date;
  readonly createdBy: string | null;
}): Command<{ settlementId: string }> {
  return {
    action: STOCK_SETTLEMENT_PREVIEW_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: input.settlementId,
    run: async ({ em }) => {
      const open = await em.findOne(OrderStockSettlement, { status: { $in: [...OPEN_STOCK_SETTLEMENT_STATUSES] } });
      if (open) throw new StockSettlementOpenError(open.id, open.status);
      em.create(OrderStockSettlement, { id: input.settlementId, status: 'previewing', asOf: input.asOf, createdBy: input.createdBy });
      await em.flush();
      return { result: { settlementId: input.settlementId }, skipAudit: true };
    },
  };
}

/** Why a batch or a finish recorded nothing: the settlement is no longer previewing, or another run moved it on. */
export type StockSettlementStepRefusal = { readonly recorded: false; readonly status: OrderStockSettlementStatus | null };

/**
 * Records one batch of a preview: its items, and `preview_cursor` moved to `cursor`. Only while the
 * settlement is `previewing` and its cursor is still `after` — what the batch was read from.
 */
export function makeRecordStockSettlementBatchCommand(input: {
  readonly settlementId: string;
  readonly after: string | null;
  readonly cursor: string;
  readonly items: readonly SentStockSettlementItem[];
}): Command<{ readonly recorded: true } | StockSettlementStepRefusal> {
  return {
    action: STOCK_SETTLEMENT_PREVIEW_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: input.settlementId,
    run: async ({ em }) => {
      const settlement = await lockSettlement(em, input.settlementId);
      if (!settlement || settlement.status !== 'previewing' || (settlement.previewCursor ?? null) !== input.after) {
        return { result: { recorded: false, status: settlement?.status ?? null }, skipAudit: true };
      }
      for (const item of input.items) {
        em.create(OrderStockSettlementItem, {
          settlementId: settlement.id,
          allocationId: item.allocationId,
          orderId: item.orderId,
          orderItemId: item.orderItemId,
          productId: item.productId,
          variantId: item.variantId,
          warehouseId: item.warehouseId,
          countedLevelId: item.countedLevelId,
          reservedLevelId: item.reservedLevelId,
          units: item.units,
          outcome: item.outcome,
          reason: item.reason,
          state: item.state,
        });
      }
      settlement.previewCursor = input.cursor;
      await em.flush();
      return { result: { recorded: true }, skipAudit: true };
    },
  };
}

/**
 * `order.stock_settlement.preview` — finishes a preview whose batches are all recorded: the consumes
 * of the short rows become `listed` (`on_hand_short`), the totals are counted from the stored items,
 * and the settlement is `previewed`. Only while it is `previewing` with its cursor still at `cursor`.
 */
export function makeFinishStockSettlementPreviewCommand(input: {
  readonly settlementId: string;
  readonly cursor: string | null;
  readonly shortLevelIds: readonly string[];
  readonly products: readonly SentStockSettlementProduct[];
}): Command<{ readonly recorded: true; readonly totals: OrderStockSettlementTotals } | StockSettlementStepRefusal> {
  return {
    action: STOCK_SETTLEMENT_PREVIEW_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: input.settlementId,
    run: async ({ em }) => {
      const settlement = await lockSettlement(em, input.settlementId);
      if (!settlement || settlement.status !== 'previewing' || (settlement.previewCursor ?? null) !== input.cursor) {
        return { result: { recorded: false, status: settlement?.status ?? null }, skipAudit: true };
      }
      if (input.shortLevelIds.length > 0) {
        await em.execute(
          `update "order_stock_settlement_items" set "outcome" = 'listed', "reason" = 'on_hand_short', "updated_at" = now()
            where "settlement_id" = ? and "outcome" = 'consume'
              and lower("counted_level_id"::text) in (select jsonb_array_elements_text(?::jsonb))`,
          [settlement.id, JSON.stringify(input.shortLevelIds.map((id) => id.toLowerCase()))],
        );
      }
      const counted = await em.execute<Array<{ outcome: SentStockSettlementOutcome; allocations: number; units: number; orders: number }>>(
        `select "outcome", count(*)::int as "allocations", coalesce(sum("units"), 0)::int as "units", 0 as "orders"
           from "order_stock_settlement_items" where "settlement_id" = ? group by "outcome"
         union all
         select null, 0, 0, count(distinct "order_id")::int from "order_stock_settlement_items" where "settlement_id" = ?`,
        [settlement.id, settlement.id],
      );
      const byOutcome = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, { allocations: 0, units: 0 }])) as Record<
        SentStockSettlementOutcome,
        { allocations: number; units: number }
      >;
      let orders = 0;
      for (const row of counted) {
        if (row.outcome === null) orders = Number(row.orders);
        else byOutcome[row.outcome] = { allocations: Number(row.allocations), units: Number(row.units) };
      }
      const totals: OrderStockSettlementTotals = {
        orders,
        allocations: OUTCOMES.reduce((sum, outcome) => sum + byOutcome[outcome].allocations, 0),
        byOutcome,
        products: [...input.products],
      };
      settlement.status = 'previewed';
      settlement.totals = totals;
      await em.flush();
      return {
        result: { recorded: true, totals },
        before: null,
        after: {
          status: settlement.status,
          asOf: settlement.asOf.toISOString(),
          orderCount: totals.orders,
          itemCount: totals.allocations,
          itemCountByOutcome: Object.fromEntries(OUTCOMES.map((outcome) => [outcome, totals.byOutcome[outcome].allocations])),
          productCount: totals.products.length,
        },
      };
    },
  };
}

/**
 * `order.stock_settlement.abandon` — closes a preview that was not applied, so that another can be
 * prepared: one `previewed`, or one still `previewing` — being built, or broken off. Only those are
 * abandoned; anything else answers `null` and records nothing. Nothing was written to the stock, so
 * there is nothing to undo.
 */
export function makeAbandonStockSettlementCommand(settlementId: string): Command<{ settlementId: string } | null> {
  return {
    action: STOCK_SETTLEMENT_ABANDON_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: settlementId,
    run: async ({ em }) => {
      // Locked, so that a batch, a finish or an apply starting meanwhile either finds it abandoned or
      // is waited for.
      const settlement = await lockSettlement(em, settlementId);
      if (!settlement || (settlement.status !== 'previewing' && settlement.status !== 'previewed')) {
        return { result: null, skipAudit: true };
      }
      const from = settlement.status;
      settlement.status = 'abandoned';
      settlement.finishedAt = new Date();
      await em.flush();
      return { result: { settlementId }, before: { status: from }, after: { status: settlement.status } };
    },
  };
}
