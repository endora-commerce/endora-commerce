import { describe, expect, it } from 'vitest';
import { DEFAULT_TASK_TAB, searchForTaskTab, taskTabFromSearch } from './task-tabs.js';

describe('the Task screen tabs in the address (issue #1524)', () => {
  it('reads the tab the address names, and the default for none or an unknown one', () => {
    expect(taskTabFromSearch(new URLSearchParams('tab=history'))).toBe('history');
    expect(taskTabFromSearch(new URLSearchParams(''))).toBe(DEFAULT_TASK_TAB);
    expect(taskTabFromSearch(new URLSearchParams('tab=board'))).toBe(DEFAULT_TASK_TAB);
  });

  it('keeps every other parameter, and drops the parameter for the default tab', () => {
    const search = new URLSearchParams('returnTo=%2Forders%2F1&tab=history');
    expect(searchForTaskTab(search, 'attachments').toString()).toBe('returnTo=%2Forders%2F1&tab=attachments');
    expect(searchForTaskTab(search, DEFAULT_TASK_TAB).toString()).toBe('returnTo=%2Forders%2F1');
  });
});

/**
 * Tabs other modules contribute through `task.detail.tabs` (`specs/197-universal-record-tabs/`
 * RT12, WP-9): an address naming one that is drawn now selects it; one that is not drawn — its
 * module off, its permission missing — opens the default tab and the address is left as it is.
 */
describe('the Task screen tabs in the address — contributed tabs (spec 197 WP-9)', () => {
  const search = (query: string): URLSearchParams => new URLSearchParams(query);

  it('opens a contributed tab while it is drawn', () => {
    expect(taskTabFromSearch(search('tab=timesheets.hours'), ['timesheets.hours'])).toBe('timesheets.hours');
  });

  it('opens the default tab for a contributed id that is not drawn now', () => {
    expect(taskTabFromSearch(search('tab=timesheets.hours'), [])).toBe(DEFAULT_TASK_TAB);
    expect(taskTabFromSearch(search('tab=timesheets.hours'))).toBe(DEFAULT_TASK_TAB);
  });

  it('opens the default tab for an address without ?tab=, whatever is contributed', () => {
    expect(taskTabFromSearch(search(''), ['timesheets.hours'])).toBe(DEFAULT_TASK_TAB);
  });

  it('keeps the screen’s own tabs its own, whatever a contribution claims', () => {
    expect(taskTabFromSearch(search('tab=attachments'), ['attachments'])).toBe('attachments');
    expect(taskTabFromSearch(search('tab=history'), [])).toBe('history');
  });

  it('writes a contributed id unencoded and keeps the other parameters', () => {
    const next = searchForTaskTab(search('returnTo=%2Ftasks&tab=history'), 'timesheets.hours');
    expect(next.toString()).toBe('returnTo=%2Ftasks&tab=timesheets.hours');
  });
});
