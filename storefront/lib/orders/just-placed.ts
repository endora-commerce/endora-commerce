/**
 * Whether the order page may thank the buyer for the order (issue #3286).
 *
 * The page is every order's page, opened from the list of orders for years, and it thanked for each
 * of them. A buyer arrives straight after placing an order in two cases only, the checkout having
 * its own page (`/checkout/success`): a one-click order, which adds `placed=1` to the address, and
 * an older gateway address that carries `payment=returned`.
 *
 * The marker stays in the address, so a reload keeps the thank-you. The age of the order is what
 * keeps a bookmark or a link in the browser's history from thanking again. The purchase conversion
 * asks none of this: it is reported once per order, whatever the heading says.
 */
export const ORDER_PLACED_MARKER = 'placed';

const JUST_PLACED_MS = 24 * 60 * 60 * 1000;

export function justPlacedOrderHref(orderId: string): string {
  return `/orders/${orderId}?${ORDER_PLACED_MARKER}=1`;
}

export function isJustPlaced(
  query: { placed?: string | undefined; payment?: string | undefined },
  order: { status: string; paymentStatus: string; placedAt: string },
  now: number = Date.now(),
): boolean {
  if (query.placed !== '1' && query.payment !== 'returned') return false;
  if (order.status === 'cancelled' || order.paymentStatus === 'refunded') return false;
  return now - Date.parse(order.placedAt) < JUST_PLACED_MS;
}
