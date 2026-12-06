/**
 * The tabs of a Task's screen (issue #1524, UX audit 2026-11-17 WORK-02):
 * what accumulates on a Task over time — its comments, its files and its
 * history — in one tabbed card, as on an Opportunity and a Project.
 *
 * The selected tab is kept in the address (`?tab=`), so a link can open the
 * history and a reload keeps the tab; the default tab is the bare address.
 *
 * **Other modules add tabs of their own** through the `task.detail.tabs`
 * record-tab zone (`specs/197-universal-record-tabs/`, WP-9); the page puts
 * them between *Attachments* and *History* and names none of them. A
 * contributed tab may not take one of these ids: the kit reads the reserved
 * set from the zone's host declaration (`RECORD_TAB_HOSTS['task.detail.tabs']`
 * in `@endora-commerce/contracts`, RT7), and `task-tabs.host-declaration.test.ts`
 * holds it equal to {@link TASK_TABS}, so a tab added or renamed here changes
 * the declaration in the same merge request (FR-024).
 */
export const TASK_TABS = ['comments', 'attachments', 'history'] as const;
export type TaskTab = (typeof TASK_TABS)[number];

export const DEFAULT_TASK_TAB: TaskTab = 'comments';
const TAB_PARAM = 'tab';

const isTaskTab = (value: string | null): value is TaskTab =>
  value !== null && (TASK_TABS as readonly string[]).includes(value);

/**
 * The tab the address asks for: one of the screen's own, or a tab another
 * module contributes through `task.detail.tabs` that is drawn now
 * (`contributed`, the ids of `useRecordTabZone`'s `tabs`;
 * `specs/197-universal-record-tabs/` RT12, WP-9). Anything else — none, an id
 * nobody declares, a contributed tab hidden by its module's presence or
 * permission — is the default tab, and the address is left alone.
 */
export function taskTabFromSearch(search: URLSearchParams, contributed: readonly string[] = []): string {
  const asked = search.get(TAB_PARAM);
  if (isTaskTab(asked)) return asked;
  return asked !== null && contributed.includes(asked) ? asked : DEFAULT_TASK_TAB;
}

/**
 * The query string that selects `tab` — one of the screen's own or a
 * contributed id — keeping every other parameter (`returnTo`); the default tab
 * is the bare address.
 */
export function searchForTaskTab(search: URLSearchParams, tab: string): URLSearchParams {
  const next = new URLSearchParams(search);
  if (tab === DEFAULT_TASK_TAB) next.delete(TAB_PARAM);
  else next.set(TAB_PARAM, tab);
  return next;
}
