import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type OrderReadPort, type OrderSentLine } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { placeSent, sentKey, type PlacedSent, type SentRow, type SentSums } from './stock-figures.js';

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

const pgUuidArray = (ids: ReadonlyArray<string | null>): string => `{${ids.map((id) => id ?? 'NULL').join(',')}}`;

/**
 * Issue #3841 — the reserved pieces of `rows` that belong to orders already sent or completed.
 *
 * Two reads, whatever the number of allocations. `orders` answers the sent lines of `productIds`
 * (`orderReadPort.listSentLines`, one statement). Then one statement here sums the open
 * allocations of those lines, grouped by the row they name and, for those that name none (made
 * before 0.118.0), by the line's product, variant and warehouse; only allocations on `rows`, or
 * naming no row in their warehouses, are summed. An allocation that names no row is placed as the
 * release places it, on its line's own row. The line ids go no further than that statement.
 *
 * Driven by the sent lines rather than by the allocations: an upgraded shop has an open allocation
 * naming no row for every order it ever shipped, and reading those of a whole warehouse on every
 * page is what this replaced.
 *
 * `orders` cannot answer — switched off, not composed, failing — and the read answers 503: "0 sent"
 * would hide the very pieces the figure is there to show.
 */
export async function readSentReservations(
  em: EntityManager,
  orders: Pick<OrderReadPort, 'listSentLines'> | undefined,
  rows: readonly SentRow[],
  productIds: ReadonlySet<string>,
): Promise<PlacedSent> {
  if (rows.length === 0 || productIds.size === 0) return { byRow: new Map(), byVariantWarehouse: new Map() };
  if (!orders) throw unavailable();
  let lines: OrderSentLine[];
  try {
    lines = await withSystemScope(SENT_SCOPE_REASON, () => orders.listSentLines([...productIds]));
  } catch (error) {
    throw error instanceof HttpError && error.statusCode === 503 ? error : unavailable();
  }
  if (lines.length === 0) return { byRow: new Map(), byVariantWarehouse: new Map() };

  const sums = (await em.execute(
    `select a.stock_level_id, coalesce(a.variant_id, sl.variant_id) as named_variant_id, a.warehouse_id,
            l.product_id, l.variant_id as line_variant_id, sum(a.quantity)::int as quantity
       from unnest(?::uuid[], ?::uuid[], ?::uuid[]) as l(order_item_id, product_id, variant_id)
       join stock_allocations a on a.order_item_id = l.order_item_id and a.released_at is null
       left join stock_levels sl on sl.id = a.stock_level_id
      where a.stock_level_id = any(?::uuid[]) or (a.stock_level_id is null and a.warehouse_id = any(?::uuid[]))
      group by 1, 2, 3, 4, 5`,
    [
      pgUuidArray(lines.map((line) => line.orderItemId)),
      pgUuidArray(lines.map((line) => line.productId)),
      pgUuidArray(lines.map((line) => line.variantId)),
      pgUuidArray([...new Set(rows.map((row) => row.id))]),
      pgUuidArray([...new Set(rows.map((row) => row.warehouseId))]),
    ],
  )) as Array<{
    stock_level_id: string | null;
    named_variant_id: string | null;
    warehouse_id: string;
    product_id: string;
    line_variant_id: string | null;
    quantity: number;
  }>;

  const answer: SentSums = { byKey: [], byLine: [] };
  for (const sum of sums) {
    const quantity = Number(sum.quantity);
    if (sum.stock_level_id !== null) answer.byKey.push({ key: sentKey(sum.stock_level_id, sum.named_variant_id), quantity });
    else answer.byLine.push({ productId: sum.product_id, variantId: sum.line_variant_id, warehouseId: sum.warehouse_id, quantity });
  }
  return placeSent(rows, answer, productIds);
}
