/**
 * Issue #3898 — when the pieces of an order sent without being taken off the stock left the
 * warehouse (design §1, §3).
 *
 * **`orders.sent_at`, when the order has one, is the moment**, over anything the history says: it is
 * stamped at the first entry into a sent status, also while `orders.stock.consume_on_sent` is off —
 * the goods did leave then. **Unless the order was sent more than once**: moved back out of a sent
 * status and sent again, its pieces may have left at either sending, and a stock run between the two
 * saw them on the shelf or not. The moment is then the window from the first sending to the last.
 *
 * `sent_at` is null for an order sent before the 0.118.0 upgrade, which the migration did not fill.
 * What says when such an order was sent is the audit log: its `order.status_transition` entries into
 * a sent status, or — for an order placed straight into one — its `order.place` /
 * `order.place_on_behalf` entry. Both record the status they wrote, and payment-driven moves record
 * their transitions too. One sending is the exact moment.
 *
 * Without such an entry the moment is a window: from the placement (the earlier of the order's
 * placement and its row, for an order brought in from elsewhere) to the first of its first completion,
 * which is an upper bound only, and `upperBound` — the upgrade, after which every sending is recorded
 * and stamps `sent_at`, or the preview itself. A window never ends before it starts.
 */

/** One audit entry as the rule reads it: when, and the status it wrote, when it names one. */
export interface SentMomentEntry {
  readonly actedAt: Date;
  readonly status: string | null;
}

export interface SentMomentInput {
  readonly placedAt: Date;
  readonly createdAt: Date;
  readonly completedAt: Date | null;
  /** `orders.sent_at`: when set, the exact moment. */
  readonly sentAt: Date | null;
  /** The order's `order.status_transition` entries. */
  readonly transitions: readonly SentMomentEntry[];
  /** Its placement entries, which record the status it was placed in. */
  readonly placements: readonly SentMomentEntry[];
}

export interface SentWindow {
  readonly from: Date;
  readonly to: Date;
  /** Whether an entry says when it was sent. */
  readonly exact: boolean;
}

export function sentWindowOf(input: SentMomentInput, sentCodes: ReadonlySet<string>, upperBound: Date): SentWindow {
  // A sending is an entry into a sent status from one that is not; a move between two sent statuses
  // is none. Read in time order, over the entries that name the status they wrote.
  const entries = [...input.transitions, ...input.placements]
    .filter((entry): entry is SentMomentEntry & { status: string } => entry.status !== null)
    .sort((a, b) => a.actedAt.getTime() - b.actedAt.getTime());
  const sendings = entries.filter((entry, index) => sentCodes.has(entry.status) && (index === 0 || !sentCodes.has(entries[index - 1]!.status)));

  // Sent more than once: the pieces may have left at any of the sendings, so the moment is a window
  // from the first to the last — `sent_at`, stamped at the first, included.
  if (sendings.length > 1) {
    const first = sendings[0]!.actedAt;
    const last = sendings[sendings.length - 1]!.actedAt;
    const from = input.sentAt !== null && input.sentAt < first ? input.sentAt : first;
    const to = input.sentAt !== null && input.sentAt > last ? input.sentAt : last;
    return { from, to, exact: false };
  }
  if (input.sentAt !== null) return { from: input.sentAt, to: input.sentAt, exact: true };
  if (sendings.length === 1) return { from: sendings[0]!.actedAt, to: sendings[0]!.actedAt, exact: true };
  const from = input.createdAt < input.placedAt ? input.createdAt : input.placedAt;
  const bound = input.completedAt !== null && input.completedAt < upperBound ? input.completedAt : upperBound;
  return { from, to: bound < from ? from : bound, exact: false };
}
