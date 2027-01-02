import type { EntityManager } from '@mikro-orm/postgresql';
import type { SentStockSettlementOrder } from '@endora-commerce/mod-inventory/ports';
import { ORDER_PLACE_AUDIT_ACTIONS } from '../commands/order-place.command.js';
import { ORDER_STATUS_TRANSITION_ACTION } from '../commands/order-status-transition.command.js';
import { sentWindowOf, type SentMomentEntry } from '../domain/sent-moment.js';
import type { OrderTransitionHistoryReader } from './order-transition-history.js';

/**
 * Issue #3898 — what a settlement's preview and its apply both tell `inventory` about an order: its
 * lines, the systems that confirmed it, and when it was sent (`domain/sent-moment.ts`).
 */

/** The 0.118.0 migration that made a sending take the pieces off: after it, every sending is recorded. */
const CONSUME_ON_SENT_MIGRATION = 'Migration20261229T214530OrdersStockConsumeEffect';

export interface SelectedOrder {
  id: string;
  business_id: string;
  sent_at: Date | string | null;
  placed_at: Date | string;
  created_at: Date | string;
  completed_at: Date | string | null;
}

export interface SelectedLine {
  id: string;
  order_id: string;
  product_id: string;
  variant_id: string | null;
}

/** The earlier of the 0.118.0 upgrade, after which every sending stamps `sent_at`, and the settlement's own instant. */
export async function settlementUpperBound(em: EntityManager, asOf: Date): Promise<Date> {
  const [upgrade] = await em.execute<Array<{ executed_at: Date | string | null }>>(
    `select min("executed_at") as "executed_at" from "mikro_orm_migrations" where "name" = ?`,
    [CONSUME_ON_SENT_MIGRATION],
  );
  const upgradedAt = upgrade?.executed_at ? new Date(upgrade.executed_at) : asOf;
  return upgradedAt < asOf ? upgradedAt : asOf;
}

/** The orders of `orderIds`, with their lines by lower-case order id, read on `em`. */
export async function readSettlementOrders(
  em: EntityManager,
  orderIds: readonly string[],
): Promise<{ orders: SelectedOrder[]; linesOf: Map<string, SelectedLine[]> }> {
  if (orderIds.length === 0) return { orders: [], linesOf: new Map() };
  const ids = JSON.stringify(orderIds.map((id) => id.toLowerCase()));
  const orders = await em.execute<SelectedOrder[]>(
    `select "id", "business_id", "sent_at", "placed_at", "created_at", "completed_at" from "orders"
      where "id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) order by "id"`,
    [ids],
  );
  const lines = await em.execute<SelectedLine[]>(
    `select "id", "order_id", "product_id", "variant_id" from "order_items"
      where "order_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) order by "id"`,
    [ids],
  );
  return { orders, linesOf: group(lines, (line) => line.order_id) };
}

/** The orders as `inventory` classifies them; `selected` have lines. */
export async function describeSettlementOrders(
  history: OrderTransitionHistoryReader,
  em: EntityManager,
  selected: readonly SelectedOrder[],
  linesOf: ReadonlyMap<string, readonly SelectedLine[]>,
  sentCodes: ReadonlySet<string>,
  upperBound: Date,
): Promise<SentStockSettlementOrder[]> {
  if (selected.length === 0) return [];
  const ids = selected.map((order) => order.id);
  const synced = await em.execute<Array<{ order_id: string; system: string }>>(
    `select distinct "order_id", "system" from "order_external_references"
      where "order_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) and "state" = 'synced'`,
    [JSON.stringify(ids)],
  );
  const syncedOf = group(synced, (row) => row.order_id);
  // Read for every order, `sent_at` or not: a second sending makes the moment a window.
  const transitions = await entriesOf(history, [ORDER_STATUS_TRANSITION_ACTION], ids);
  const placements = await entriesOf(history, [ORDER_PLACE_AUDIT_ACTIONS.storefront, ORDER_PLACE_AUDIT_ACTIONS.on_behalf], ids);

  return selected.map((order): SentStockSettlementOrder => {
    const key = order.id.toLowerCase();
    const window = sentWindowOf(
      {
        placedAt: new Date(order.placed_at),
        createdAt: new Date(order.created_at),
        completedAt: order.completed_at === null ? null : new Date(order.completed_at),
        sentAt: order.sent_at === null ? null : new Date(order.sent_at),
        transitions: transitions.get(key) ?? [],
        placements: placements.get(key) ?? [],
      },
      sentCodes,
      upperBound,
    );
    return {
      orderId: order.id,
      items: (linesOf.get(key) ?? []).map((line) => ({ orderItemId: line.id, productId: line.product_id, variantId: line.variant_id })),
      syncedSystems: (syncedOf.get(key) ?? []).map((row) => row.system),
      sentWindow: { from: window.from, to: window.to },
    };
  });
}

/** The orders' audit entries of `actions`, as the sent moment reads them, by lower-case order id. */
async function entriesOf(
  history: OrderTransitionHistoryReader,
  actions: readonly string[],
  orderIds: readonly string[],
): Promise<Map<string, SentMomentEntry[]>> {
  const byOrder = new Map<string, SentMomentEntry[]>();
  for (const action of [...new Set(actions)]) {
    const entries = await history.findByObjectIds({
      action,
      // Both a transition and a placement are recorded against the order.
      objectType: 'order',
      objectIds: orderIds,
    });
    for (const entry of entries) {
      const status = entry.stateAfter?.['status'];
      const key = entry.objectId.toLowerCase();
      byOrder.set(key, [...(byOrder.get(key) ?? []), { actedAt: new Date(entry.actedAt), status: typeof status === 'string' ? status : null }]);
    }
  }
  return byOrder;
}

/** Rows grouped by a key, in lower case. */
export function group<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row).toLowerCase();
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}
