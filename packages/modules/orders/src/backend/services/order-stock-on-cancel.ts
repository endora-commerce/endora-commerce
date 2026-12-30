import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderStockOnCancel } from '@endora-commerce/contracts';
import type { Order } from '../entities/order.entity.js';
import type { OrderStockSettings } from './order-stock-settings.js';

/**
 * Issue #3841 — what the cancel dialog of a sent order lists to add back by hand when the parcel
 * returns. Cancelling a sent order gives nothing back to the stock: its pieces left the warehouse,
 * whether they were taken off when it was sent or are taken off by the cancellation itself (an
 * order sent before this release).
 *
 * Built from `orders`' own records, so it is answered while `inventory` is off too:
 *  - nothing when the order is not sent, or the switch is off (a release then gives back what is
 *    held, as before);
 *  - the lines a completed `stock.consume` recorded, when there is one — an allocation left to an
 *    ERP's run is not among them;
 *  - otherwise the order's lines, unless a system confirmed the order (`synced`): which of its
 *    allocations that system's runs keep is `inventory`'s to know, so nothing is listed rather
 *    than a list that may be wrong;
 *  - a sent order with nothing to list is still answered, `unlisted`, so the dialog says in one
 *    sentence that its pieces do not come back by themselves.
 */
export function stockOnCancelLines(input: {
  readonly sent: boolean;
  readonly switchedOn: boolean;
  /** The `result` of the order's completed `stock.consume`, if any. */
  readonly consumed: Record<string, unknown> | null;
  readonly hasSyncedReference: boolean;
  readonly items: ReadonlyArray<{ readonly id: string; readonly quantity: number }>;
}): OrderStockOnCancel | null {
  if (!input.sent || !input.switchedOn) return null;
  const listed = (lines: OrderStockOnCancel['lines']): OrderStockOnCancel =>
    lines.length > 0 ? { lines } : { lines: [], unlisted: true };
  const recorded = input.consumed && input.consumed['switchedOff'] !== true ? input.consumed['lines'] : undefined;
  if (Array.isArray(recorded)) {
    return listed(
      recorded.flatMap((line: unknown) => {
        const { orderItemId, units } = (line ?? {}) as { orderItemId?: unknown; units?: unknown };
        return typeof orderItemId === 'string' && typeof units === 'number' && units > 0 ? [{ orderItemId, units }] : [];
      }),
    );
  }
  if (input.hasSyncedReference) return listed([]);
  return listed(input.items.filter((item) => item.quantity > 0).map((item) => ({ orderItemId: item.id, units: item.quantity })));
}

/** {@link stockOnCancelLines} for one order, read on `em` (tenant-filtered by the caller's scope). */
export async function stockOnCancelOf(
  em: EntityManager,
  order: Pick<Order, 'id' | 'status' | 'sentAt'>,
  settings: OrderStockSettings,
): Promise<OrderStockOnCancel | null> {
  const sent = order.sentAt != null || (await settings.sentStatusCodes()).has(order.status);
  if (!sent || order.status === 'cancelled') return null;
  const switchedOn = await settings.consumeOnSent();
  if (!switchedOn) return null;
  const [consumedRows, syncedRows, itemRows] = await Promise.all([
    em.execute<Array<{ result: Record<string, unknown> | null }>>(
      `select "result" from "order_transition_effects"
        where "order_id" = ? and "effect" = 'stock.consume' and "completed_at" is not null
        order by "completed_at" desc limit 1`,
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
    consumed: consumedRows[0]?.result ?? null,
    hasSyncedReference: syncedRows.length > 0,
    items: itemRows.map((row) => ({ id: row.id, quantity: Number(row.quantity) })),
  });
}
