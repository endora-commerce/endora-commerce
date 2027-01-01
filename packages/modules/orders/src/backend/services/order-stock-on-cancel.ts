import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderStockOnCancel } from '@endora-commerce/contracts';
import type { Order } from '../entities/order.entity.js';
import type { OrderStockSettings } from './order-stock-settings.js';

/**
 * Issue #3841 — what the cancel dialog of a sent order lists to add back by hand when the parcel
 * returns. Cancelling an order whose pieces were taken off the stock gives nothing back: they left
 * the warehouse, whether they were taken off when it was sent or by the cancellation itself (a
 * consume still owed, for example while `inventory` is off).
 *
 * Built from `orders`' own records:
 *  - nothing while `inventory` is off: a module that is off behaves as if never installed
 *    (Principle XVII), so there is no stock to speak of;
 *  - nothing when the order is not sent, or the switch is off (a release then gives back what is
 *    held, as before);
 *  - while a consume is still owed, the order's lines — the cancel takes them off first — unless a
 *    system confirmed the order (`synced`): which of its allocations that system's runs keep is
 *    `inventory`'s to know, so nothing is listed rather than a list that may be wrong;
 *  - otherwise the lines the completed consumes recorded, added up — an allocation left to an
 *    ERP's run is not among them;
 *  - a sent order with nothing to list is still answered, `unlisted`, so the dialog says in one
 *    sentence that its pieces do not come back by themselves. That is also the answer for an order
 *    no consume was owed for — sent before the upgrade (settled by #3898), placed straight into a
 *    sent status — or whose consume ran with the switch off: its cancel releases, as before.
 */
export function stockOnCancelLines(input: {
  readonly sent: boolean;
  readonly switchedOn: boolean;
  /** Whether `inventory` is present. */
  readonly inventoryPresent: boolean;
  /** The `result` of each of the order's completed `stock.consume` rows. */
  readonly consumed: ReadonlyArray<Record<string, unknown> | null>;
  /** Whether a `stock.consume` of the order is still owed. */
  readonly consumePending: boolean;
  readonly hasSyncedReference: boolean;
  readonly items: ReadonlyArray<{ readonly id: string; readonly quantity: number }>;
}): OrderStockOnCancel | null {
  if (!input.inventoryPresent || !input.sent || !input.switchedOn) return null;
  const listed = (lines: OrderStockOnCancel['lines']): OrderStockOnCancel =>
    lines.length > 0 ? { lines } : { lines: [], unlisted: true };
  if (input.consumePending) {
    if (input.hasSyncedReference) return listed([]);
    return listed(input.items.filter((item) => item.quantity > 0).map((item) => ({ orderItemId: item.id, units: item.quantity })));
  }
  const units = new Map<string, number>();
  for (const result of input.consumed) {
    if (!result || result['switchedOff'] === true || !Array.isArray(result['lines'])) continue;
    for (const line of result['lines'] as unknown[]) {
      const { orderItemId, units: n } = (line ?? {}) as { orderItemId?: unknown; units?: unknown };
      if (typeof orderItemId === 'string' && typeof n === 'number' && n > 0) units.set(orderItemId, (units.get(orderItemId) ?? 0) + n);
    }
  }
  return listed([...units].map(([orderItemId, n]) => ({ orderItemId, units: n })));
}

/** {@link stockOnCancelLines} for one order, read on `em` (tenant-filtered by the caller's scope). */
export async function stockOnCancelOf(
  em: EntityManager,
  order: Pick<Order, 'id' | 'status' | 'sentAt'>,
  settings: OrderStockSettings,
  inventoryPresent: boolean,
): Promise<OrderStockOnCancel | null> {
  if (!inventoryPresent) return null;
  const sent = order.sentAt != null || (await settings.sentStatusCodes()).has(order.status);
  if (!sent || order.status === 'cancelled') return null;
  const switchedOn = await settings.consumeOnSent();
  if (!switchedOn) return null;
  const [consumeRows, syncedRows, itemRows] = await Promise.all([
    em.execute<Array<{ result: Record<string, unknown> | null; completed: boolean }>>(
      `select "result", ("completed_at" is not null) as "completed" from "order_transition_effects"
        where "order_id" = ? and "effect" = 'stock.consume' order by "created_at"`,
      [order.id],
    ),
    em.execute<Array<{ one: number }>>(
      `select 1 as "one" from "order_external_references" where "order_id" = ? and "state" = 'synced' limit 1`,
      [order.id],
    ),
    em.execute<Array<{ id: string; quantity: number }>>(
      `select "id", "quantity" from "order_items" where "order_id" = ? order by "id"`,
      [order.id],
    ),
  ]);
  return stockOnCancelLines({
    sent,
    switchedOn,
    inventoryPresent,
    consumed: consumeRows.filter((row) => row.completed).map((row) => row.result),
    consumePending: consumeRows.some((row) => !row.completed),
    hasSyncedReference: syncedRows.length > 0,
    items: itemRows.map((row) => ({ id: row.id, quantity: Number(row.quantity) })),
  });
}
