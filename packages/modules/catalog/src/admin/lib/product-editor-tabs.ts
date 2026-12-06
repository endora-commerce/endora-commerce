/**
 * The product editor's own tabs, as data.
 *
 * **A tab's id is part of an address**: the editor selects a tab from `?tab=<id>`, so an id that is
 * renamed breaks every link somebody saved.
 *
 * Other modules add tabs of their own through the `product.editor.tabs` zone
 * (`specs/197-universal-record-tabs/`); the editor puts them after its last tab and names none of
 * them. A contributed tab may not take one of these ids, nor a retired alias: the kit reads the
 * reserved set from the zone's host declaration (`RECORD_TAB_HOSTS['product.editor.tabs']` in
 * `@endora-commerce/contracts`, RT7), and `product-editor-tabs.host-declaration.test.ts` holds it
 * equal to {@link TAB_IDS} and the keys of {@link REMOVED_TABS}, so a tab added or retired here
 * changes the declaration in the same merge request (FR-024).
 */
export const TAB_IDS = [
  'details',
  'attributes',
  'pricing',
  'variants',
  'composite',
  'media',
  'inventory',
  'links',
  'channels',
  'seo',
] as const;

/** One of the editor's own tabs. */
export type TabId = (typeof TAB_IDS)[number];

/** The tab an address that names none, or names one nobody may see, opens on. */
export const DEFAULT_TAB_ID = 'details' satisfies TabId;

/**
 * Issue #1510 (UX audit CAT-10, DEC-09) — tab ids the editor no longer has, and where their old
 * addresses land: Attachments is a section of "Media & files", and the Scope map is a drawer
 * (`?scopeMap=1`) over whichever tab was open. The editor rewrites such an address (`replace`).
 */
export const REMOVED_TABS: Readonly<Record<string, { tab: TabId | null; scopeMap: boolean }>> = {
  attachments: { tab: 'media', scopeMap: false },
  scopes: { tab: null, scopeMap: true },
};

/** Whether `id` is one of the editor's own tabs. */
export function isOwnTab(id: string): id is TabId {
  return (TAB_IDS as readonly string[]).includes(id);
}
