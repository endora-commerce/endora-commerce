/**
 * The quote request detail's own tabs, as data.
 *
 * **A tab's id is part of an address**: the screen selects a tab from `?tab=<id>`
 * (`specs/197-universal-record-tabs/` RT12), so an id that is renamed breaks every link somebody
 * saved.
 *
 * Other modules add tabs of their own through the `quote_request.detail.tabs` zone; the screen puts
 * them between Modify and History and names none of them. A contributed tab may not take one of
 * these ids: the kit reads the reserved set from the zone's host declaration
 * (`RECORD_TAB_HOSTS['quote_request.detail.tabs']` in `@endora-commerce/contracts`, RT7), and
 * `rfq-detail-tabs.host-declaration.test.ts` holds it equal to {@link RFQ_TAB_IDS}, so a tab added
 * or retired here changes the declaration in the same merge request (FR-024).
 */
export const RFQ_TAB_IDS = ['overview', 'modify', 'history'] as const;

/** One of the screen's own tabs. */
export type RfqTab = (typeof RFQ_TAB_IDS)[number];

/** The tab an address that names none, or names one nobody may see, opens on. */
export const DEFAULT_RFQ_TAB = 'overview' satisfies RfqTab;

/** Whether `id` is one of the screen's own tabs. */
export function isOwnRfqTab(id: string): id is RfqTab {
  return (RFQ_TAB_IDS as readonly string[]).includes(id);
}

/**
 * The tab `?tab=<requested>` opens (RT12, FR-013, FR-014): one of the screen's own tabs it draws —
 * every one but Modify on a closed request — or a contributed tab that is drawn now. Anything else,
 * an absent `?tab=` included, opens {@link DEFAULT_RFQ_TAB}; the caller leaves the address alone.
 */
export function activeRfqTab(
  requested: string | null,
  drawn: { readonly terminal: boolean; readonly contributed: readonly string[] },
): string {
  if (requested === null) return DEFAULT_RFQ_TAB;
  if (isOwnRfqTab(requested)) return requested === 'modify' && drawn.terminal ? DEFAULT_RFQ_TAB : requested;
  return drawn.contributed.includes(requested) ? requested : DEFAULT_RFQ_TAB;
}
