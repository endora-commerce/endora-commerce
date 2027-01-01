import { LockMode, QueryOrder } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  SentStockSettlementApplied,
  SentStockSettlementApplyAnswer,
  SentStockSettlementOrder,
  SentStockSettlementOutcome,
  SentStockSettlementPlanItem,
  SentStockSettlementProduct,
  SentStockSettlementReason,
  SentStockSettlementState,
} from '../../ports/index.js';
import { StockAllocation } from '../entities/stock-allocation.entity.js';
import { consumeFromLevel } from './stock-consumption.js';
import { lockStockLevels } from './stock-level-locks.js';
import { lockProductsForReading, perVariantProducts } from './stock-scope.js';
import { classifyInDetail, settledFigures, type CountWriteAudit, type CountWriteCache, type SettlementRow } from './sent-stock-settlement.js';

/**
 * Issue #3898, part 2 — applying one batch of a stored settlement of sent orders, on the caller's
 * transaction, which has locked the batch's orders first (`orders … for update`, by id).
 *
 * **Locks, in the one order every stock writer takes** (`stock-scope.ts`): the products' stock mode,
 * shared, as a placement and a sending's consume take it; the allocations, `for update` by id; the
 * stock rows of the products in the allocations' warehouses, `for update` by (product, variant nulls
 * first, warehouse). A live consume, cancellation or synchronisation of the same order or rows waits
 * for the batch, or the batch for it, and neither waits in a circle.
 *
 * **Under the locks, classified again, and only what is found then is written.** An item is applied
 * when its allocation is still open, the rules give the stored outcome again on the same rows, no
 * count write and no run reached the row after the preview's `asOf`, and — for a consume — the row
 * still holds the pieces; otherwise it is left as it is ({@link decideSettledItem}). A consume takes
 * `on_hand` off the counted row and `reserved` off the allocation's row, both clamped at 0, as a
 * sending does; a free takes `reserved` only. Both end the allocation with `released_at =
 * consumed_at`, which is what a later release, consume or run reads to leave it alone.
 *
 * Nothing is announced per batch. The settlement announces once, at its end: the low-stock digest
 * ({@link InventoryReservationApplyPort.announceSettled}), and, for the products a free made orderable
 * again, {@link InventoryReservationApplyPort.announceRelease}, as a cancellation's release does.
 */

/** What {@link decideSettledItem} weighs for one stored item. */
export interface SettledItemFacts {
  readonly stored: {
    readonly outcome: SentStockSettlementOutcome;
    readonly reason: SentStockSettlementReason;
    readonly units: number;
    readonly countedLevelId: string | null;
    readonly reservedLevelId: string | null;
    /** When the operator confirmed a listed item as a free (`operator_confirmed`). */
    readonly confirmedAt?: Date | null;
    /** The reason the item was listed for, kept when the operator confirmed it. */
    readonly listedReason?: SentStockSettlementReason | null;
  };
  /** Whether the allocation is still open. */
  readonly open: boolean;
  /** What the rules say now, under the locks; `null` when they answered nothing for it. */
  readonly now: {
    readonly outcome: SentStockSettlementOutcome;
    readonly countedLevelId: string | null;
    readonly reservedLevelId: string | null;
    readonly lastCountWrite: Date | null;
    readonly runCompletedAt: Date | null;
  } | null;
  /** What the counted row holds now, less what this batch took off it already. */
  readonly countedOnHand: number;
  readonly asOf: Date;
}

/** What the apply does with one stored item. */
export function decideSettledItem(facts: SettledItemFacts): Exclude<SentStockSettlementState, 'pending'> {
  const { stored, now } = facts;
  if (!facts.open || now === null) return 'skipped';
  // Settles nothing: as it was, or — found otherwise now — for the operator to look at again. A row
  // too short for its consumes is the settlement's rule over every batch, so one batch finds those
  // consumes again: that is as it was.
  if (stored.outcome !== 'consume' && stored.outcome !== 'free') {
    const asItWas = now.outcome === stored.outcome || (stored.reason === 'on_hand_short' && now.outcome === 'consume');
    return asItWas ? 'skipped' : 'changed_since_preview';
  }
  const sameRows = (a: string | null, b: string | null): boolean => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
  const onSameRows = sameRows(now.countedLevelId, stored.countedLevelId) && sameRows(now.reservedLevelId, stored.reservedLevelId);
  if (stored.reason === 'operator_confirmed') {
    // The operator answered a listed case: "on hand is now the shelf count". The rules must still
    // list it, on the same rows, and nothing may have counted the row since the answer. A line listed
    // because on hand held too few pieces is found as a consume by one batch, as at the preview: the
    // short rule weighs the whole settlement.
    const answeredAt = stored.confirmedAt?.getTime();
    if (stored.outcome !== 'free' || answeredAt === undefined) return 'changed_since_preview';
    const stillListed = now.outcome === 'listed' || (stored.listedReason === 'on_hand_short' && now.outcome === 'consume');
    if (!stillListed || !onSameRows) return 'changed_since_preview';
    const since = Math.max(answeredAt, facts.asOf.getTime());
    if ((now.lastCountWrite?.getTime() ?? -Infinity) > since || (now.runCompletedAt?.getTime() ?? -Infinity) > since) {
      return 'changed_since_preview';
    }
    return 'done';
  }
  if (now.outcome !== stored.outcome) return 'changed_since_preview';
  if (!onSameRows) return 'changed_since_preview';
  const asOf = facts.asOf.getTime();
  if ((now.lastCountWrite?.getTime() ?? -Infinity) > asOf || (now.runCompletedAt?.getTime() ?? -Infinity) > asOf) {
    return 'changed_since_preview';
  }
  if (stored.outcome === 'consume' && facts.countedOnHand < stored.units) return 'changed_since_preview';
  return 'done';
}

/** {@link InventoryReservationApplyPort.settleSentBeforeUpgrade}: one batch, on the caller's transaction. */
export async function applySentBatch(
  em: EntityManager,
  audit: CountWriteAudit,
  input: { orders: readonly SentStockSettlementOrder[]; plan: readonly SentStockSettlementPlanItem[]; asOf: Date },
  cache?: CountWriteCache,
): Promise<SentStockSettlementApplyAnswer> {
  // command-coverage-ignore: the stock side of an audited settlement. The caller runs this inside
  // the `order.stock_settlement.apply` Command's batch, on its transaction, and records each order
  // it settles as a completed `stock.consume` follow-up naming the settlement.
  const orderIds = input.orders.map((order) => order.orderId);
  if (input.plan.length === 0) return { items: [], orders: orderIds.map((orderId) => ({ orderId, openLeft: 0 })), products: [] };
  const productIds = [...new Set(input.orders.flatMap((order) => order.items.map((item) => item.productId.toLowerCase())))];

  // 1. The products' stock mode, shared, before anything else of the stock.
  await lockProductsForReading(em, productIds);
  // 2. The allocations, by id. Waiting on the lock re-reads `released_at`.
  const allocations = await em.find(
    StockAllocation,
    { id: { $in: input.plan.map((item) => item.allocationId) } },
    { lockMode: LockMode.PESSIMISTIC_WRITE, orderBy: { id: QueryOrder.ASC }, refresh: true },
  );
  const allocationById = new Map(allocations.map((allocation) => [allocation.id.toLowerCase(), allocation]));
  // 3. Every row of the products in the allocations' warehouses, by (product, variant, warehouse).
  const lineById = new Map(input.orders.flatMap((order) => order.items.map((line) => [line.orderItemId.toLowerCase(), line] as const)));
  const pairs = new Map<string, { productId: string; warehouseId: string }>();
  for (const item of input.plan) {
    const allocation = allocationById.get(item.allocationId.toLowerCase());
    const line = allocation ? lineById.get(allocation.orderItemId.toLowerCase()) : undefined;
    if (allocation && line) pairs.set(`${line.productId}|${allocation.warehouseId}`.toLowerCase(), { productId: line.productId, warehouseId: allocation.warehouseId });
  }
  const levels = pairs.size === 0 ? [] : await lockStockLevels(em, { $or: [...pairs.values()] });
  const levelById = new Map(levels.map((level) => [level.id.toLowerCase(), level]));
  const perVariant = new Set([...(await perVariantProducts(em, productIds))].map((id) => id.toLowerCase()));
  const rowsNow = (): SettlementRow[] =>
    levels.map((level) => ({
      id: level.id,
      productId: level.productId,
      variantId: level.variantId ?? null,
      warehouseId: level.warehouseId,
      onHand: level.onHand,
      reserved: level.reserved,
      retired: level.retiredAt != null,
    }));
  const before = settledFigures(rowsNow(), perVariant, []);

  // 4. Classified again, on what the locks hold now.
  const { items: now, detail } = await classifyInDetail(em, audit, input.orders, cache);
  const nowById = new Map(now.map((item) => [item.allocationId.toLowerCase(), item]));

  // 5. Each stored item, in allocation order: written only as found now.
  const at = new Date();
  const taken = new Map<string, number>();
  const applied: SentStockSettlementApplied[] = [];
  for (const item of [...input.plan].sort((a, b) => compareIds(a.allocationId, b.allocationId))) {
    const key = item.allocationId.toLowerCase();
    const allocation = allocationById.get(key);
    const found = nowById.get(key);
    const facts = detail.get(key);
    const counted = found?.countedLevelId ? levelById.get(found.countedLevelId.toLowerCase()) : undefined;
    const countedKey = counted?.id.toLowerCase() ?? '';
    const state = decideSettledItem({
      stored: item,
      open: allocation !== undefined && allocation.releasedAt == null,
      now: found
        ? {
            outcome: found.outcome,
            countedLevelId: found.countedLevelId,
            reservedLevelId: found.reservedLevelId,
            lastCountWrite: facts?.lastCountWrite ?? null,
            runCompletedAt: facts?.runCompletedAt ?? null,
          }
        : null,
      countedOnHand: (counted?.onHand ?? 0) - (taken.get(countedKey) ?? 0),
      asOf: input.asOf,
    });
    applied.push({ allocationId: item.allocationId, state, outcome: found?.outcome ?? null, reason: found?.reason ?? null, units: item.units });
    if (state !== 'done' || !allocation || !found) continue;

    const reservedOn = found.reservedLevelId ? levelById.get(found.reservedLevelId.toLowerCase()) : undefined;
    if (item.outcome === 'consume') {
      const left = consumeFromLevel({ onHand: counted?.onHand ?? 0, reserved: reservedOn?.reserved ?? 0 }, item.units);
      if (counted) counted.onHand = left.onHand;
      if (reservedOn) reservedOn.reserved = left.reserved;
      taken.set(countedKey, (taken.get(countedKey) ?? 0) + item.units);
    } else if (reservedOn) {
      reservedOn.reserved = Math.max(0, reservedOn.reserved - item.units);
    }
    allocation.releasedAt = at;
    allocation.consumedAt = at;
  }
  await em.flush();

  // 6. Per order, what is still open and not left to a run; per product, the figures either side.
  const leftToRun = new Set(now.filter((item) => item.outcome === 'left_to_run').map((item) => item.allocationId.toLowerCase()));
  const openRows = (await em.execute(
    `select a."id", a."order_item_id" from "stock_allocations" a
      where a."order_item_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) and a."released_at" is null`,
    [JSON.stringify(input.orders.flatMap((order) => order.items.map((line) => line.orderItemId.toLowerCase())))],
  )) as Array<{ id: string; order_item_id: string }>;
  const orderOfItem = new Map(input.orders.flatMap((order) => order.items.map((line) => [line.orderItemId.toLowerCase(), order.orderId] as const)));
  const openLeft = new Map(orderIds.map((orderId) => [orderId, 0]));
  for (const row of openRows) {
    if (leftToRun.has(row.id.toLowerCase())) continue;
    const orderId = orderOfItem.get(row.order_item_id.toLowerCase());
    if (orderId) openLeft.set(orderId, (openLeft.get(orderId) ?? 0) + 1);
  }
  const after = new Map(settledFigures(rowsNow(), perVariant, []).map((product) => [product.productId.toLowerCase(), product]));
  const products: SentStockSettlementProduct[] = before.map((product) => {
    const settled = after.get(product.productId.toLowerCase())!;
    return {
      productId: product.productId,
      onHandBefore: product.onHandBefore,
      onHandAfter: settled.onHandBefore,
      reservedBefore: product.reservedBefore,
      reservedAfter: settled.reservedBefore,
      orderableBefore: product.orderableBefore,
      orderableAfter: settled.orderableBefore,
    };
  });
  return { items: applied, orders: [...openLeft].map(([orderId, open]) => ({ orderId, openLeft: open })), products };
}

const compareIds = (a: string, b: string): number => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0);
