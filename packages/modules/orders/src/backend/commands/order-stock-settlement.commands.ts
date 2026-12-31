import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type {
  SentStockSettlementAnswer,
  SentStockSettlementOrder,
  SentStockSettlementOutcome,
} from '@endora-commerce/mod-inventory/ports';
import {
  OPEN_STOCK_SETTLEMENT_STATUSES,
  OrderStockSettlement,
  type OrderStockSettlementStatus,
  type OrderStockSettlementTotals,
} from '../entities/order-stock-settlement.entity.js';
import { OrderStockSettlementItem } from '../entities/order-stock-settlement-item.entity.js';

/**
 * Issue #3898 — the two Commands of a settlement's preview: preparing it and abandoning it. Both
 * write this module's settlement tables only; neither writes stock.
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

/** What preparing a preview found, besides the rows it stored. */
export interface PreparedStockSettlement {
  readonly settlementId: string;
  readonly asOf: Date;
  readonly totals: OrderStockSettlementTotals;
  readonly answer: SentStockSettlementAnswer;
}

export interface PrepareStockSettlementInput {
  readonly settlementId: string;
  readonly asOf: Date;
  readonly createdBy: string | null;
  /** The orders to settle, read on the Command's transaction. */
  readonly select: (em: EntityManager) => Promise<readonly SentStockSettlementOrder[]>;
  /** `inventory`'s classifier, in preview mode, on the same transaction. */
  readonly classify: (em: EntityManager, orders: readonly SentStockSettlementOrder[]) => Promise<SentStockSettlementAnswer>;
}

/** The totals of an answer: orders and allocations, and allocations and pieces per outcome. */
export function totalsOf(answer: SentStockSettlementAnswer): OrderStockSettlementTotals {
  const byOutcome = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, { allocations: 0, units: 0 }])) as Record<
    SentStockSettlementOutcome,
    { allocations: number; units: number }
  >;
  for (const item of answer.items) {
    byOutcome[item.outcome].allocations += 1;
    byOutcome[item.outcome].units += item.units;
  }
  return {
    orders: new Set(answer.items.map((item) => item.orderId)).size,
    allocations: answer.items.length,
    byOutcome,
    products: answer.products,
  };
}

/**
 * `order.stock_settlement.preview` — prepares a stored preview: a settlement in `previewing`, its
 * items as `inventory` classified the selected orders' open allocations, then `previewed` with its
 * totals, in one transaction. A settlement already open refuses it ({@link StockSettlementOpenError});
 * one opened meanwhile is refused by the unique partial index at the first flush.
 */
export function makePrepareStockSettlementCommand(input: PrepareStockSettlementInput): Command<PreparedStockSettlement> {
  return {
    action: STOCK_SETTLEMENT_PREVIEW_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: input.settlementId,
    run: async ({ em }) => {
      const open = await em.findOne(OrderStockSettlement, { status: { $in: [...OPEN_STOCK_SETTLEMENT_STATUSES] } });
      if (open) throw new StockSettlementOpenError(open.id, open.status);

      const settlement = em.create(OrderStockSettlement, {
        id: input.settlementId,
        status: 'previewing',
        asOf: input.asOf,
        createdBy: input.createdBy,
      });
      await em.flush();

      const answer = await input.classify(em, await input.select(em));
      for (const item of answer.items) {
        em.create(OrderStockSettlementItem, {
          settlementId: settlement.id,
          allocationId: item.allocationId,
          orderId: item.orderId,
          orderItemId: item.orderItemId,
          productId: item.productId,
          variantId: item.variantId,
          warehouseId: item.warehouseId,
          units: item.units,
          outcome: item.outcome,
          reason: item.reason,
          state: item.state,
        });
      }
      const totals = totalsOf(answer);
      settlement.status = 'previewed';
      settlement.totals = totals;
      await em.flush();

      return {
        result: { settlementId: settlement.id, asOf: input.asOf, totals, answer },
        before: null,
        after: {
          status: settlement.status,
          asOf: input.asOf.toISOString(),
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
 * prepared. Only a settlement still `previewing` or `previewed` is abandoned; anything else answers
 * `null` and records nothing. Nothing was written to the stock, so there is nothing to undo.
 */
export function makeAbandonStockSettlementCommand(settlementId: string): Command<{ settlementId: string } | null> {
  return {
    action: STOCK_SETTLEMENT_ABANDON_ACTION,
    objectType: STOCK_SETTLEMENT_OBJECT_TYPE,
    objectId: settlementId,
    run: async ({ em }) => {
      // Locked, so that an apply starting meanwhile either finds it abandoned or is waited for.
      const settlement = await em.findOne(
        OrderStockSettlement,
        { id: settlementId },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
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
