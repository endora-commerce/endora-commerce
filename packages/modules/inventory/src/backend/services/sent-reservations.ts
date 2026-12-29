import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type OrderReadPort, type OrderSentQuantities, type OrderSentQuantityEntry } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { placeSent, sentKey, type PlacedSent, type SentRow } from './stock-figures.js';

/** Allocations asked about per call of `orderReadPort.sumSentQuantities`. */
export const SENT_CHUNK = 1000;

/**
 * Why the question is asked in the system scope: `reserved` counts the orders of every
 * organization, so a sent figure confined to the organizations an administrator sees would be too
 * small, and the hint built from it would have them type a wrong count.
 */
const SENT_SCOPE_REASON = 'inventory: sent pieces among the reserved stock, which every organization shares (issue #3841)';

const unavailable = (): HttpError =>
  new HttpError(503, ERROR_CODES.MODULE_DISABLED, 'The orders already sent cannot be read just now, so the stock figures are not shown.', {
    module: 'orders',
  });

/**
 * Issue #3841 — the reserved pieces of `rows` that belong to orders already sent or completed.
 *
 * One statement reads the open allocations on those rows, and the open allocations that record no
 * row at all (made before 0.117) in the rows' warehouses; then `orders` sums the sent ones, a
 * thousand allocations per call. Only sums come back from it. An allocation that records no row is
 * placed as the release places it, on its line's own row, and only for `productIds`.
 *
 * `orders` cannot answer — switched off, not composed, failing — and the read answers 503: "0 sent"
 * would hide the very pieces the figure is there to show.
 */
export async function readSentReservations(
  em: EntityManager,
  orders: Pick<OrderReadPort, 'sumSentQuantities'> | undefined,
  rows: readonly SentRow[],
  productIds: ReadonlySet<string>,
): Promise<PlacedSent> {
  if (rows.length === 0) return { byRow: new Map(), byVariantWarehouse: new Map() };
  const uuidArray = (ids: Iterable<string>): string => `{${[...new Set(ids)].join(',')}}`;
  const allocations = (await em.execute(
    `select a.order_item_id, a.quantity, a.warehouse_id, a.stock_level_id, coalesce(a.variant_id, sl.variant_id) as named_variant_id
       from stock_allocations a
       left join stock_levels sl on sl.id = a.stock_level_id
      where a.released_at is null
        and (a.stock_level_id = any(?::uuid[]) or (a.stock_level_id is null and a.warehouse_id = any(?::uuid[])))
      order by a.id`,
    [uuidArray(rows.map((row) => row.id)), uuidArray(rows.map((row) => row.warehouseId))],
  )) as Array<{
    order_item_id: string;
    quantity: number;
    warehouse_id: string;
    stock_level_id: string | null;
    named_variant_id: string | null;
  }>;
  if (allocations.length === 0) return { byRow: new Map(), byVariantWarehouse: new Map() };
  if (!orders) throw unavailable();

  const entries: OrderSentQuantityEntry[] = allocations.map((allocation) => ({
    orderItemId: allocation.order_item_id,
    quantity: Number(allocation.quantity),
    warehouseId: allocation.warehouse_id,
    key: allocation.stock_level_id === null ? null : sentKey(allocation.stock_level_id, allocation.named_variant_id),
  }));
  const answer: OrderSentQuantities = { byKey: [], byLine: [] };
  for (let start = 0; start < entries.length; start += SENT_CHUNK) {
    const chunk = entries.slice(start, start + SENT_CHUNK);
    let part: OrderSentQuantities;
    try {
      part = await withSystemScope(SENT_SCOPE_REASON, () => orders.sumSentQuantities(chunk));
    } catch (error) {
      throw error instanceof HttpError && error.statusCode === 503 ? error : unavailable();
    }
    answer.byKey.push(...part.byKey);
    answer.byLine.push(...part.byLine);
  }
  return placeSent(rows, answer, productIds);
}
