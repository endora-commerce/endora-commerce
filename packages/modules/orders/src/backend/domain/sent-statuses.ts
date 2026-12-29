import { ORDER_STATUS_COMPLETED } from './order-status-graph.js';

/** The status in which the goods of an order have left the seller, as the lifecycle is seeded. */
export const SEEDED_SENT_STATUS = 'shipment_sent';

/**
 * Issue #3841 — the statuses in which the goods of an order have left the seller: `sent`, and
 * `completed`, which is a system status and always follows it. One home for the set, so that the
 * refund mark and `orderReadPort.sumSentQuantities` cannot disagree about it.
 *
 * A deployment whose lifecycle names the sent status differently passes its code. A code no order
 * holds — `shipment_sent` deleted from the lifecycle — matches nothing, which is the truth.
 */
export function sentStatusCodes(sent: string = SEEDED_SENT_STATUS): ReadonlySet<string> {
  return new Set([sent, ORDER_STATUS_COMPLETED]);
}
