import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type {
  InventoryReservationApplyPort,
  SentStockSettlementApplyAnswer,
  SentStockSettlementItem,
  SentStockSettlementOutcome,
  SentStockSettlementProduct,
  SentStockSettlementState,
} from '@endora-commerce/mod-inventory/ports';
import {
  OPEN_STOCK_SETTLEMENT_STATUSES,
  OrderStockSettlement,
  type OrderStockSettlementApplied,
  type OrderStockSettlementStatus,
  type OrderStockSettlementTotals,
  type StockSettlementCount,
} from '../entities/order-stock-settlement.entity.js';
import { OrderStockSettlementItem } from '../entities/order-stock-settlement-item.entity.js';
import { OrderTransitionEffect } from '../entities/order-transition-effect.entity.js';
import { describeSettlementOrders, readSettlementOrders } from '../services/stock-settlement-orders.js';
import type { OrderTransitionHistoryReader } from '../services/order-transition-history.js';

/**
 * Issue #3898 — the Commands of a settlement: of its preview — starting it, recording one batch of
 * it, finishing it, and abandoning it, which write this module's settlement tables only — and of its
 * apply — starting it, applying one batch, finishing it and stamping its digest. Only an apply batch
 * writes stock, through `inventory`'s port.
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
export const STOCK_SETTLEMENT_APPLY_ACTION = 'order.stock_settlement.apply';
export const STOCK_SETTLEMENT_CONFIRM_ACTION = 'order.stock_settlement.confirm';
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
      // Issue #3964 — the progress the screen reads, kept here rather than counted from the items.
      settlement.itemsTotal = (settlement.itemsTotal ?? 0) + input.items.length;
      settlement.lastProgressAt = new Date();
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
        reasons: await reasonsOfSettlement(em, settlement.id),
      };
      settlement.status = 'previewed';
      settlement.totals = totals;
      // Every item is still `pending`: the count is the one the totals just made.
      settlement.itemsTotal = totals.allocations;
      settlement.lastProgressAt = new Date();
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

/*
 * ---------------------------------------------------------------------------------------------
 * The apply (issue #3898, part 2).
 *
 * **Two audit entries per apply**, `order.stock_settlement.apply`: its start, which is the moment
 * stock begins to change and cannot be undone, and its finish, with what was written. The batches in
 * between are its steps; each order they settle has a completed `stock.consume` row of origin
 * `repair`, naming the settlement, which is that order's record.
 * ---------------------------------------------------------------------------------------------
 */

const WRITTEN: ReadonlyArray<'consume' | 'free'> = ['consume', 'free'];
const NONE: StockSettlementCount = { allocations: 0, units: 0 };


/** `order.stock_settlement.apply` — a `previewed` settlement starts being applied. */
export function makeStartStockSettlementApplyCommand(
  settlementId: string,
): Command<{ readonly started: true } | StockSettlementStepRefusal> {
  return {
    action: STOCK_SETTLEMENT_APPLY_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: settlementId,
    run: async ({ em }) => {
      const settlement = await lockSettlement(em, settlementId);
      if (!settlement || settlement.status !== 'previewed') {
        return { result: { recorded: false, status: settlement?.status ?? null }, skipAudit: true };
      }
      settlement.status = 'applying';
      settlement.startedAt = new Date();
      settlement.lastProgressAt = settlement.startedAt;
      await em.flush();
      return { result: { started: true }, before: { status: 'previewed' }, after: { status: settlement.status } };
    },
  };
}

/** What one apply batch did. */
export interface StockSettlementBatchResult {
  readonly applied: true;
  readonly items: number;
  readonly done: number;
  readonly changedSincePreview: number;
  readonly skipped: number;
}

/**
 * One batch of an apply, in one transaction: the stored items still `pending` of `orders`, executed as
 * the locks find them.
 *
 * 1. The settlement's row, so that two runs never take one batch.
 * 2. The orders, `for update`, by id — first among the stock's locks, as a sending's consume and a
 *    cancellation's release take them. An order no longer in a sent status, or whose own
 *    `stock.consume` is owed, is not settled here: its items are `changed_since_preview`.
 *    The orders are read and described — their lines, the systems that confirmed them, when they
 *    were sent — on this transaction, after their locks: a confirmation or a resending takes the
 *    order's lock too, so nothing the classification reads predates the batch.
 * 3. `inventory`'s port, which takes the products' stock mode, the allocations and the stock rows in
 *    that order, classifies again and writes what it finds.
 * 4. Each item's state; per order it settled, a completed `stock.consume` row of origin `repair`
 *    with the lines it took and the settlement's id; `sent_at` — never overwritten — once the order
 *    has no open allocation left but those left to a stock run; and per product what it changed,
 *    added to `order_stock_settlement_products`. The settlement's own totals are left alone: the
 *    finish counts what was written from the items.
 *
 * All of it commits together, or none of it does.
 */
export function makeApplyStockSettlementBatchCommand(input: {
  readonly settlementId: string;
  /** The batch: the orders whose stored items it executes. One that no longer exists has its items `skipped`. */
  readonly orderIds: readonly string[];
  readonly sentCodes: ReadonlySet<string>;
  /** The latest moment an order without a recorded sending can have been sent (`settlementUpperBound`). */
  readonly upperBound: Date;
  /** Where the orders' sendings are recorded. */
  readonly history: OrderTransitionHistoryReader;
  readonly port: Pick<InventoryReservationApplyPort, 'settleSentBeforeUpgrade'>;
}): Command<StockSettlementBatchResult | StockSettlementStepRefusal> {
  return {
    action: STOCK_SETTLEMENT_APPLY_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: input.settlementId,
    run: async ({ em }) => {
      const settlement = await lockSettlement(em, input.settlementId);
      if (!settlement || settlement.status !== 'applying') {
        return { result: { recorded: false, status: settlement?.status ?? null }, skipAudit: true };
      }
      const ids = [...new Set(input.orderIds.map((id) => id.toLowerCase()))].sort();
      const locked = await em.execute<Array<{ id: string; organization_id: string; status: string; sent_at: Date | string | null }>>(
        `select "id", "organization_id", "status", "sent_at" from "orders"
          where "id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) order by "id" for update`,
        [JSON.stringify(ids)],
      );
      const owed = await em.execute<Array<{ order_id: string }>>(
        `select distinct "order_id" from "order_transition_effects"
          where "order_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) and "effect" = 'stock.consume' and "completed_at" is null`,
        [JSON.stringify(ids)],
      );
      const items = await em.find(
        OrderStockSettlementItem,
        { settlementId: settlement.id, orderId: { $in: ids }, state: 'pending' },
        { orderBy: { allocationId: 'asc' } },
      );

      const lockedById = new Map(locked.map((row) => [row.id.toLowerCase(), row]));
      const owedIds = new Set(owed.map((row) => row.order_id.toLowerCase()));
      const read = await readSettlementOrders(em, locked.map((row) => row.id));
      const described = await describeSettlementOrders(input.history, em, read.orders, read.linesOf, input.sentCodes, input.upperBound);
      const settling = described.filter((order) => {
        const row = lockedById.get(order.orderId.toLowerCase());
        return row !== undefined && input.sentCodes.has(row.status) && !owedIds.has(order.orderId.toLowerCase());
      });
      const settlingIds = new Set(settling.map((order) => order.orderId.toLowerCase()));
      const plan = items.filter((item) => settlingIds.has(item.orderId.toLowerCase()));
      const answer: SentStockSettlementApplyAnswer =
        plan.length > 0
          ? await input.port.settleSentBeforeUpgrade(em, {
              orders: settling,
              plan: plan.map((item) => ({
                allocationId: item.allocationId,
                outcome: item.outcome,
                reason: item.reason,
                units: item.units,
                countedLevelId: item.countedLevelId ?? null,
                reservedLevelId: item.reservedLevelId ?? null,
                confirmedAt: item.confirmedAt ?? null,
                listedReason: item.listedReason ?? null,
              })),
              asOf: settlement.asOf,
              runKey: settlement.id,
            })
          : { items: [], orders: [], products: [] };
      const appliedById = new Map(answer.items.map((applied) => [applied.allocationId.toLowerCase(), applied]));

      const counts = { done: 0, changedSincePreview: 0, skipped: 0 };
      const linesOf = new Map<string, Map<string, number>>();
      const consumedOf = new Map<string, { consumed: number; freed: number; units: number }>();
      for (const item of items) {
        const applied = appliedById.get(item.allocationId.toLowerCase());
        const state: Exclude<SentStockSettlementState, 'pending'> = !settlingIds.has(item.orderId.toLowerCase())
          ? lockedById.has(item.orderId.toLowerCase())
            ? 'changed_since_preview'
            : 'skipped'
          : (applied?.state ?? 'skipped');
        item.state = state;
        const writes = item.outcome === 'consume' || item.outcome === 'free';
        if (state === 'done' && writes) {
          const outcome = item.outcome as 'consume' | 'free';
          counts.done += 1;
          const orderKey = item.orderId.toLowerCase();
          const lines = linesOf.get(orderKey) ?? new Map<string, number>();
          lines.set(item.orderItemId, (lines.get(item.orderItemId) ?? 0) + item.units);
          linesOf.set(orderKey, lines);
          const taken = consumedOf.get(orderKey) ?? { consumed: 0, freed: 0, units: 0 };
          consumedOf.set(orderKey, {
            consumed: taken.consumed + (outcome === 'consume' ? 1 : 0),
            freed: taken.freed + (outcome === 'free' ? 1 : 0),
            units: taken.units + item.units,
          });
        } else if (state === 'changed_since_preview') {
          counts.changedSincePreview += 1;
        } else {
          counts.skipped += 1;
        }
      }

      const now = new Date();
      const openLeft = new Map(answer.orders.map((order) => [order.orderId.toLowerCase(), order.openLeft]));
      const itemById = new Map(items.map((item) => [item.allocationId.toLowerCase(), item]));
      const leftToRunOf = new Map<string, number>();
      for (const applied of answer.items) {
        if (applied.outcome !== 'left_to_run') continue;
        const item = itemById.get(applied.allocationId.toLowerCase());
        if (item) leftToRunOf.set(item.orderId.toLowerCase(), (leftToRunOf.get(item.orderId.toLowerCase()) ?? 0) + 1);
      }
      for (const order of settling) {
        const key = order.orderId.toLowerCase();
        const row = lockedById.get(key)!;
        const taken = consumedOf.get(key);
        if (taken) {
          em.create(OrderTransitionEffect, {
            organizationId: row.organization_id,
            orderId: row.id,
            effect: 'stock.consume',
            reason: 'order_sent',
            origin: 'repair',
            attempts: 1,
            nextAttemptAt: now,
            lastAttemptAt: now,
            completedAt: now,
            result: {
              consumed: taken.consumed,
              freed: taken.freed,
              units: taken.units,
              leftToStockRun: leftToRunOf.get(key) ?? 0,
              lines: [...linesOf.get(key)!].map(([orderItemId, units]) => ({ orderItemId, units })),
              settlementId: settlement.id,
            },
          });
        }
        if (row.sent_at === null && (openLeft.get(key) ?? 1) === 0) {
          await em.execute(`update "orders" set "sent_at" = ? where "id" = ? and "sent_at" is null`, [order.sentWindow.to, row.id]);
        }
      }

      const changed = answer.products
        // A product the batch changed nothing of is left out.
        .filter((product) => product.onHandBefore !== product.onHandAfter || product.reservedBefore !== product.reservedAfter)
        .map((product) => [
          product.productId.toLowerCase(),
          product.onHandBefore - product.onHandAfter,
          product.reservedBefore - product.reservedAfter,
          product.orderableAfter - product.orderableBefore,
        ]);
      await em.flush();
      if (changed.length > 0) {
        await em.execute(
          `insert into "order_stock_settlement_products" ("settlement_id", "product_id", "on_hand_taken", "reserved_freed", "orderable_added")
           select ?, (c->>0)::uuid, (c->>1)::int, (c->>2)::int, (c->>3)::int from jsonb_array_elements(?::jsonb) c
           on conflict ("settlement_id", "product_id") do update set
             "on_hand_taken" = "order_stock_settlement_products"."on_hand_taken" + excluded."on_hand_taken",
             "reserved_freed" = "order_stock_settlement_products"."reserved_freed" + excluded."reserved_freed",
             "orderable_added" = "order_stock_settlement_products"."orderable_added" + excluded."orderable_added"`,
          [settlement.id, JSON.stringify(changed)],
        );
      }
      // Issue #3964 — the progress the screen reads: each item this batch took out of `pending`, by the
      // state it left it in.
      settlement.itemsDone = (settlement.itemsDone ?? 0) + items.filter((item) => item.state === 'done').length;
      settlement.itemsChanged = (settlement.itemsChanged ?? 0) + items.filter((item) => item.state === 'changed_since_preview').length;
      settlement.itemsSkipped = (settlement.itemsSkipped ?? 0) + items.filter((item) => item.state === 'skipped').length;
      settlement.lastProgressAt = new Date();
      settlement.lastError = null;
      await em.flush();
      return { result: { applied: true, items: items.length, ...counts }, skipAudit: true };
    },
  };
}

/**
 * `order.stock_settlement.apply` — finishes an apply none of whose items is still `pending`: how what
 * was written differs from the preview, and the settlement `finished`.
 */
export function makeFinishStockSettlementApplyCommand(
  settlementId: string,
): Command<{ readonly finished: true; readonly applied: OrderStockSettlementApplied } | StockSettlementStepRefusal> {
  return {
    action: STOCK_SETTLEMENT_APPLY_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: settlementId,
    run: async ({ em }) => {
      const settlement = await lockSettlement(em, settlementId);
      if (!settlement || settlement.status !== 'applying') {
        return { result: { recorded: false, status: settlement?.status ?? null }, skipAudit: true };
      }
      const [pending] = await em.execute<Array<{ pending: number }>>(
        `select count(*)::int as "pending" from "order_stock_settlement_items" where "settlement_id" = ? and "state" = 'pending'`,
        [settlement.id],
      );
      if (Number(pending?.pending ?? 0) > 0) return { result: { recorded: false, status: settlement.status }, skipAudit: true };
      const byState = await em.execute<Array<{ state: SentStockSettlementState; allocations: number }>>(
        `select "state", count(*)::int as "allocations" from "order_stock_settlement_items" where "settlement_id" = ? group by "state"`,
        [settlement.id],
      );

      const totals = settlement.totals as OrderStockSettlementTotals;
      const was = await appliedOfSettlement(em, settlement.id);
      const deltaByOutcome = Object.fromEntries(
        WRITTEN.map((outcome) => [
          outcome,
          {
            allocations: was.done[outcome].allocations - totals.byOutcome[outcome].allocations,
            units: was.done[outcome].units - totals.byOutcome[outcome].units,
          },
        ]),
      ) as Record<'consume' | 'free', StockSettlementCount>;
      const differsFromPreview = WRITTEN.some((outcome) => deltaByOutcome[outcome].allocations !== 0 || deltaByOutcome[outcome].units !== 0);
      const applied: OrderStockSettlementApplied = { ...was, deltaByOutcome, differsFromPreview };
      settlement.totals = { ...totals, applied };
      settlement.status = 'finished';
      settlement.finishedAt = new Date();
      settlement.lastError = null;
      // Issue #3964 — counted once, here: the progress as the items end, whatever the batches kept.
      const countOf = (state: SentStockSettlementState): number => Number(byState.find((row) => row.state === state)?.allocations ?? 0);
      settlement.itemsTotal = byState.reduce((sum, row) => sum + Number(row.allocations), 0);
      settlement.itemsDone = countOf('done');
      settlement.itemsChanged = countOf('changed_since_preview');
      settlement.itemsSkipped = countOf('skipped');
      settlement.lastProgressAt = settlement.finishedAt;
      await em.flush();
      return {
        result: { finished: true, applied },
        before: { status: 'applying' },
        after: {
          status: settlement.status,
          itemCountByState: Object.fromEntries(byState.map((row) => [row.state, Number(row.allocations)])),
          itemCountByOutcomeDone: Object.fromEntries(WRITTEN.map((outcome) => [outcome, applied.done[outcome].allocations])),
          differsFromPreview,
        },
      };
    },
  };
}

/** What an apply wrote, counted from its items and its products. */
export async function appliedOfSettlement(em: EntityManager, settlementId: string): Promise<OrderStockSettlementApplied> {
  const rows = await em.execute<Array<{ state: SentStockSettlementState; outcome: SentStockSettlementOutcome; allocations: number; units: number }>>(
    `select "state", "outcome", count(*)::int as "allocations", coalesce(sum("units"), 0)::int as "units"
       from "order_stock_settlement_items" where "settlement_id" = ? group by "state", "outcome"`,
    [settlementId],
  );
  const sum = (match: (row: (typeof rows)[number]) => boolean): StockSettlementCount =>
    rows.filter(match).reduce((total, row) => ({ allocations: total.allocations + Number(row.allocations), units: total.units + Number(row.units) }), NONE);
  const products = await em.execute<Array<{ product_id: string; on_hand_taken: number; reserved_freed: number; orderable_added: number }>>(
    `select "product_id", "on_hand_taken", "reserved_freed", "orderable_added" from "order_stock_settlement_products"
      where "settlement_id" = ? order by "product_id"`,
    [settlementId],
  );
  return {
    done: {
      consume: sum((row) => row.state === 'done' && row.outcome === 'consume'),
      free: sum((row) => row.state === 'done' && row.outcome === 'free'),
    },
    changedSincePreview: sum((row) => row.state === 'changed_since_preview'),
    // An item that writes nothing is skipped by design; one that would have written was no longer open.
    skipped: sum((row) => row.state === 'skipped' && (row.outcome === 'consume' || row.outcome === 'free')),
    products: Object.fromEntries(
      products.map((row) => [
        row.product_id.toLowerCase(),
        {
          productId: row.product_id.toLowerCase(),
          onHandTaken: Number(row.on_hand_taken),
          reservedFreed: Number(row.reserved_freed),
          orderableAdded: Number(row.orderable_added),
        },
      ]),
    ),
  };
}

/**
 * Announces a finished settlement once: `announce` runs under the settlement's row lock and
 * `digest_sent_at` is stamped in the same transaction. A second run — the CLI and the worker at once —
 * waits for the lock and finds it stamped; an announcement that throws rolls the stamp back, and the
 * next run tries again. Answers whether this run announced.
 */
export function makeAnnounceStockSettlementCommand(settlementId: string, announce: () => Promise<void>): Command<boolean> {
  return {
    action: STOCK_SETTLEMENT_APPLY_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: settlementId,
    run: async ({ em }) => {
      const settlement = await lockSettlement(em, settlementId);
      if (!settlement || settlement.status !== 'finished' || settlement.digestSentAt) return { result: false, skipAudit: true };
      await announce();
      settlement.digestSentAt = new Date();
      await em.flush();
      return { result: true, skipAudit: true };
    },
  };
}

/** Keeps why the last apply batch failed, so that the screen can say it; the batch itself rolled back. */
export function makeRecordStockSettlementErrorCommand(settlementId: string, message: string): Command<void> {
  return {
    action: STOCK_SETTLEMENT_APPLY_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: settlementId,
    run: async ({ em }) => {
      const settlement = await lockSettlement(em, settlementId);
      if (settlement) {
        settlement.lastError = message.slice(0, 1000);
        await em.flush();
      }
      return { result: undefined, skipAudit: true };
    },
  };
}

/**
 * Issue #3964 — a new run of a failed apply has started: the failure it recorded is cleared before its
 * first batch, so that the screen stops showing it. Run by the queued run itself, never by the start
 * that queues it: a job that was never queued leaves the failure on the screen. A new failure is
 * recorded again. Only for a settlement still `applying` whose failure is still `read`, the one the
 * run read: a failure another run recorded since is kept, as one conditional update.
 */
export function makeClearStockSettlementErrorCommand(settlementId: string, read: string): Command<void> {
  return {
    action: STOCK_SETTLEMENT_APPLY_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: settlementId,
    run: async ({ em }) => {
      await em.nativeUpdate(OrderStockSettlement, { id: settlementId, status: 'applying', lastError: read }, { lastError: null });
      return { result: undefined, skipAudit: true };
    },
  };
}

/**
 * Issue #3964 — records that the settlement moved, just before a step that writes nothing while it
 * runs and may take long on a large shop: the preview's totals and the apply's finish. The screen
 * measures a stall from this moment. Only while the settlement is still in `status`.
 */
export function makeRecordStockSettlementProgressCommand(
  settlementId: string,
  status: Extract<OrderStockSettlementStatus, 'previewing' | 'applying'>,
): Command<void> {
  return {
    action: status === 'previewing' ? STOCK_SETTLEMENT_PREVIEW_ACTION : STOCK_SETTLEMENT_APPLY_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: settlementId,
    run: async ({ em }) => {
      await em.nativeUpdate(OrderStockSettlement, { id: settlementId, status }, { lastProgressAt: new Date() });
      return { result: undefined, skipAudit: true };
    },
  };
}

/** The reasons among a settlement's items, with their counts, in reason order (issue #3964). */
export async function reasonsOfSettlement(em: EntityManager, settlementId: string): Promise<Array<{ reason: string; allocations: number }>> {
  const rows = await em.execute<Array<{ reason: string; allocations: number }>>(
    `select "reason", count(*)::int as "allocations" from "order_stock_settlement_items" where "settlement_id" = ?
      group by "reason" order by "reason"`,
    [settlementId],
  );
  return rows.map((row) => ({ reason: row.reason, allocations: Number(row.allocations) }));
}

/**
 * `order.stock_settlement.confirm` — the operator's answer to listed items of a `previewed`
 * settlement: "On hand is now the shelf count: free the reservation". Each becomes `free`, reason
 * `operator_confirmed`, stamped with the moment; it never consumes, and the apply frees it only while
 * the rules still list it and nothing counted the row since. An item not listed, not pending or not
 * of this settlement is left out. The totals are counted again: per outcome from the items, and per
 * product through `total`, the moves summed as the preview's finish sums them.
 */
export function makeConfirmStockSettlementItemsCommand(input: {
  readonly settlementId: string;
  readonly itemIds: readonly string[];
  readonly total: (moves: readonly SentStockSettlementMoveRow[]) => Promise<readonly SentStockSettlementProduct[]>;
}): Command<{ readonly confirmed: number } | StockSettlementStepRefusal> {
  return {
    action: STOCK_SETTLEMENT_CONFIRM_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: input.settlementId,
    run: async ({ em }) => {
      const settlement = await lockSettlement(em, input.settlementId);
      if (!settlement || settlement.status !== 'previewed') {
        return { result: { recorded: false, status: settlement?.status ?? null }, skipAudit: true };
      }
      const updated = await em.execute<Array<{ id: string }>>(
        `update "order_stock_settlement_items"
            set "outcome" = 'free', "reason" = 'operator_confirmed', "listed_reason" = "reason", "confirmed_at" = now(),
                "updated_at" = now()
          where "settlement_id" = ? and "outcome" = 'listed' and "state" = 'pending'
            and "id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)
          returning "id"`,
        [settlement.id, JSON.stringify(input.itemIds.map((id) => id.toLowerCase()))],
      );
      if (updated.length === 0) return { result: { confirmed: 0 }, skipAudit: true };

      const counted = await em.execute<Array<{ outcome: SentStockSettlementOutcome; allocations: number; units: number }>>(
        `select "outcome", count(*)::int as "allocations", coalesce(sum("units"), 0)::int as "units"
           from "order_stock_settlement_items" where "settlement_id" = ? group by "outcome"`,
        [settlement.id],
      );
      const moves = await em.execute<SentStockSettlementMoveRow[]>(
        `select "product_id", "counted_level_id", "reserved_level_id", "outcome", sum("units")::int as "units"
           from "order_stock_settlement_items" where "settlement_id" = ?
          group by "product_id", "counted_level_id", "reserved_level_id", "outcome"`,
        [settlement.id],
      );
      const byOutcome = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, { allocations: 0, units: 0 }])) as Record<
        SentStockSettlementOutcome,
        { allocations: number; units: number }
      >;
      for (const row of counted) byOutcome[row.outcome] = { allocations: Number(row.allocations), units: Number(row.units) };
      const totals = settlement.totals as OrderStockSettlementTotals;
      settlement.totals = { ...totals, byOutcome, products: [...(await input.total(moves))], reasons: await reasonsOfSettlement(em, settlement.id) };
      await em.flush();
      return {
        result: { confirmed: updated.length },
        before: null,
        after: {
          status: settlement.status,
          confirmedCount: updated.length,
          itemCountByOutcome: Object.fromEntries(OUTCOMES.map((outcome) => [outcome, byOutcome[outcome].allocations])),
        },
      };
    },
  };
}

/** One row of a settlement's items summed per product, row pair and outcome, as the totals read them. */
export interface SentStockSettlementMoveRow {
  readonly product_id: string;
  readonly counted_level_id: string | null;
  readonly reserved_level_id: string | null;
  readonly outcome: SentStockSettlementOutcome;
  readonly units: number;
}
