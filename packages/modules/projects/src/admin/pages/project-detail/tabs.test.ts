import { describe, expect, it } from 'vitest';
import { DEFAULT_TAB_ID, PROJECT_TABS, offeredTabs, searchForTab, tabFromSearch } from './tabs.js';

/**
 * Which tab an address opens on the Project detail (`specs/197-universal-record-tabs/` RT12,
 * WP-8): one of the screen's own tabs that is offered, or a tab another module contributes through
 * `project.detail.tabs` that is drawn now; anything else is the default tab, and the address is
 * left as it is.
 */
describe('tabFromSearch', () => {
  const search = (query: string): URLSearchParams => new URLSearchParams(query);
  const everyTab = offeredTabs(() => true);
  const withoutTasks = offeredTabs((surface) => surface.module !== 'tasks');

  it('opens the default tab for an address without ?tab=', () => {
    expect(tabFromSearch(search(''), everyTab, ['timesheets.hours'])).toBe(DEFAULT_TAB_ID);
  });

  it('opens one of the screen’s own offered tabs', () => {
    expect(tabFromSearch(search('tab=history'), everyTab)).toBe('history');
    expect(tabFromSearch(search('tab=tasks'), everyTab)).toBe('tasks');
  });

  it('opens a contributed tab while it is drawn', () => {
    expect(tabFromSearch(search('tab=timesheets.hours'), everyTab, ['timesheets.hours'])).toBe('timesheets.hours');
  });

  it('opens the default tab for a contributed id that is not drawn now', () => {
    expect(tabFromSearch(search('tab=timesheets.hours'), everyTab, [])).toBe(DEFAULT_TAB_ID);
    expect(tabFromSearch(search('tab=timesheets.hours'), everyTab)).toBe(DEFAULT_TAB_ID);
  });

  it('opens the default tab for an own tab that is not offered, even if a contribution claims its id', () => {
    // The kit never draws a contribution with a reserved id; the screen does not trust that either.
    expect(tabFromSearch(search('tab=tasks'), withoutTasks, ['tasks'])).toBe(DEFAULT_TAB_ID);
  });

  it('keeps PROJECT_TABS as the default list of own tabs', () => {
    expect(tabFromSearch(search('tab=stages'))).toBe('stages');
    expect(PROJECT_TABS.some((tab) => tab.id === 'stages')).toBe(true);
  });
});

describe('searchForTab', () => {
  it('writes a contributed id unencoded and keeps the other parameters', () => {
    const next = searchForTab(new URLSearchParams('returnTo=%2Fprojects&tab=notes'), 'timesheets.hours');
    expect(next.toString()).toBe('returnTo=%2Fprojects&tab=timesheets.hours');
  });

  it('makes the default tab the bare address', () => {
    expect(searchForTab(new URLSearchParams('tab=notes&x=1'), DEFAULT_TAB_ID).toString()).toBe('x=1');
  });
});
