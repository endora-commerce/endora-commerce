/**
 * The customer detail's own tabs, as data.
 *
 * Issue #1517 (UX audit SALES-22) — **Profile** is the account and everything the page Save or an
 * immediate field changes; **Activity** is what the customer did — orders, quote requests, carts —
 * read-only. Issue #3627 — **History** is what was changed on the account. **A tab's id is part of an address**: the screen selects a tab from `?tab=<id>`
 * (Profile being the bare address), so an id that is renamed breaks every link somebody saved.
 *
 * Other modules add tabs of their own through the `customer.detail.tabs` zone
 * (`specs/197-universal-record-tabs/`); the screen puts them between Profile and Activity and names
 * none of them. A contributed tab may not take one of these ids: the kit reads the reserved set
 * from the zone's host declaration (`RECORD_TAB_HOSTS['customer.detail.tabs']` in
 * `@endora-commerce/contracts`, RT7), and `customer-detail-tabs.test.ts` holds it equal to
 * {@link CUSTOMER_TAB_IDS}, so a tab added or retired here changes the declaration in the same
 * merge request (FR-024).
 */
export const CUSTOMER_TAB_IDS = ['profile', 'activity', 'history'] as const;

/** One of the screen's own tabs. */
export type CustomerTab = (typeof CUSTOMER_TAB_IDS)[number];

/** The tab the bare address, an unknown id, or one nobody may see now opens on. */
export const DEFAULT_TAB_ID = 'profile' satisfies CustomerTab;

/**
 * The tab `?tab=` names: one of the screen's own, or a contributed one in `contributedIds` — the
 * contributed tabs the reader can see now. Anything else opens Profile (RT12).
 */
export function customerTabOf(value: string | null, contributedIds: readonly string[] = []): string {
  if (value === null) return DEFAULT_TAB_ID;
  if ((CUSTOMER_TAB_IDS as readonly string[]).includes(value) || contributedIds.includes(value)) return value;
  return DEFAULT_TAB_ID;
}
