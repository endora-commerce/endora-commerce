/**
 * The organization detail's own tabs, as data (issue #1515, UX audit SALES-02).
 *
 * **A tab's id is part of an address**: the screen selects a tab from `?tab=<id>` (Overview is the
 * bare address), so an id that is renamed breaks every link somebody saved.
 *
 * Other modules add tabs of their own through the `organization.detail.tabs` zone
 * (`specs/197-universal-record-tabs/`); the screen puts them after its last tab and names none of
 * them. A contributed tab may not take one of these ids: the kit reads the reserved set from the
 * zone's host declaration (`RECORD_TAB_HOSTS['organization.detail.tabs']` in
 * `@endora-commerce/contracts`, RT7), and `organization-detail-tabs.host-declaration.test.ts` holds
 * it equal to {@link ORGANIZATION_TAB_IDS}, so a tab added here changes the declaration in the same
 * merge request (FR-024).
 *
 * **Overview**: status, the `organization.detail.overview` panels, address, hierarchy, custom
 * fields — the status last for an active organization, first otherwise. **Members & roles**. **Commerce**:
 * channels, ordering rules, price lists and the `organization.detail.after` panels. **Tax**: the
 * tax identity, its corrections and the VAT validation. **Sales**: the sales representatives and
 * the `organization.detail.sales` panels, offered only while one of them has something to show.
 * **History**: what was done to the organization, by whom and when (issue #1031).
 */
export const ORGANIZATION_TAB_IDS = ['overview', 'members', 'commerce', 'tax', 'sales', 'history'] as const;

/** One of the screen's own tabs. */
export type OrganizationTab = (typeof ORGANIZATION_TAB_IDS)[number];

/** The tab the bare address, and an address naming a tab nobody may see, opens on. */
export const DEFAULT_ORGANIZATION_TAB = 'overview' satisfies OrganizationTab;

/**
 * The tab `?tab=` names: one of the screen's own, or one of `contributedIds` (the tabs other
 * modules contribute that this reader can see now); Overview for anything else, and for Sales when
 * it is not offered (RT12, FR-014).
 */
export function organizationTabOf(
  value: string | null,
  salesShown: boolean,
  contributedIds: readonly string[] = [],
): string {
  if (value !== null && contributedIds.includes(value)) return value;
  const tab = ORGANIZATION_TAB_IDS.find((candidate) => candidate === value) ?? DEFAULT_ORGANIZATION_TAB;
  return tab === 'sales' && !salesShown ? DEFAULT_ORGANIZATION_TAB : tab;
}
