import { describe, expect, it } from 'vitest';
import { activeRfqTab, isOwnRfqTab } from './rfq-detail-tabs.js';

/**
 * Which tab the quote request detail opens for `?tab=<id>`
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT12; FR-013, FR-014; WP-7).
 */
describe('activeRfqTab', () => {
  const open = { terminal: false, contributed: ['test_probe.notes'] };

  it('opens Overview for an address without ?tab=', () => {
    expect(activeRfqTab(null, open)).toBe('overview');
  });

  it('opens each of the screen’s own tabs it draws', () => {
    expect(activeRfqTab('overview', open)).toBe('overview');
    expect(activeRfqTab('modify', open)).toBe('modify');
    expect(activeRfqTab('history', open)).toBe('history');
  });

  it('opens a drawn contributed tab', () => {
    expect(activeRfqTab('test_probe.notes', open)).toBe('test_probe.notes');
  });

  it('opens Overview for a contributed tab that is not drawn, and for an unknown id', () => {
    expect(activeRfqTab('test_probe.hidden', open)).toBe('overview');
    expect(activeRfqTab('nonsense', open)).toBe('overview');
    expect(activeRfqTab('', open)).toBe('overview');
  });

  it('opens Overview for ?tab=modify on a closed request, which has no Modify tab', () => {
    expect(activeRfqTab('modify', { terminal: true, contributed: [] })).toBe('overview');
    expect(activeRfqTab('history', { terminal: true, contributed: [] })).toBe('history');
  });
});

describe('isOwnRfqTab', () => {
  it('knows the screen’s own tabs and nothing else', () => {
    expect(isOwnRfqTab('modify')).toBe(true);
    expect(isOwnRfqTab('test_probe.notes')).toBe(false);
  });
});
