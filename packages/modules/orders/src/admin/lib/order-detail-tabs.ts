/**
 * The order detail's own tabs, as data (issue #1445, UX audit DS-12).
 *
 * **A tab's id is part of an address**: the screen selects a tab from `?tab=<id>` (Overview is the
 * bare address; `specs/197-universal-record-tabs/` RT12, FR-013), so an id that is renamed breaks
 * every link somebody saved.
 *
 * Other modules add tabs of their own through the `order.detail.tabs` zone
 * (`specs/197-universal-record-tabs/`); the screen puts them after Comments and names none of them.
 * A contributed tab may not take one of these ids: the kit reads the reserved set from the zone's
 * host declaration (`RECORD_TAB_HOSTS['order.detail.tabs']` in `@endora-commerce/contracts`, RT7),
 * and `order-detail-tabs.test.ts` holds it equal to {@link ORDER_TAB_IDS}, so a tab added or retired
 * here changes the declaration in the same merge request (FR-024).
 *
 * **Overview**: the items, totals, parties and status controls. **Payment**: the body of the
 * `order.detail.payment` zone, offered only while that zone has a contributor (Z15). **Delivery**:
 * the shipments, offered only while the `shipments` module is on. **Comments**: the conversation about the order.
 */
export const ORDER_TAB_IDS = ['overview', 'payment', 'delivery', 'comments'] as const;

/** One of the screen's own tabs. */
export type OrderTab = (typeof ORDER_TAB_IDS)[number];

/** The tab the bare address, and an address naming a tab nobody may see, opens on. */
export const DEFAULT_ORDER_TAB = 'overview' satisfies OrderTab;

/**
 * The tab `?tab=` names: one of the screen's own, or one of `contributedIds` (the tabs other
 * modules contribute that this reader can see now); Overview for anything else, and for
 * Payment or Delivery while it is not `shown` (RT12, FR-014).
 */
export function orderTabOf(
  value: string | null,
  shown: { readonly payment: boolean; readonly delivery: boolean },
  contributedIds: readonly string[] = [],
): string {
  if (value !== null && contributedIds.includes(value)) return value;
  const tab = ORDER_TAB_IDS.find((candidate) => candidate === value) ?? DEFAULT_ORDER_TAB;
  return (tab === 'payment' && !shown.payment) || (tab === 'delivery' && !shown.delivery) ? DEFAULT_ORDER_TAB : tab;
}
