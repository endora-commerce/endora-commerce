import { describe, expect, it } from 'vitest';
import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { CUSTOMER_TAB_IDS, DEFAULT_TAB_ID, customerTabOf } from './customer-detail-tabs.js';

/**
 * The customer detail's record-tab host declaration
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7, RT10 item 7; data-model §1;
 * FR-024; WP-6, T053).
 *
 * The kit reserves the declaration's ids, not the screen's constants, so the two must not drift: a
 * tab this screen adds or retires changes its declaration in the same merge request, and this test
 * is what says so.
 */
describe('the customer.detail.tabs host declaration', () => {
  const host = RECORD_TAB_HOSTS['customer.detail.tabs'];

  it('is customers’', () => {
    expect(host.hostModule).toBe('customers');
  });

  it('reserves exactly the screen’s own tab ids', () => {
    expect([...host.reservedIds]).toEqual([...CUSTOMER_TAB_IDS]);
  });

  it('lands an unknown or hidden ?tab= on the screen’s default tab', () => {
    expect(host.defaultTab).toBe(DEFAULT_TAB_ID);
  });
});

/** `?tab=` → the selected tab (RT12): an own tab, a visible contributed one, else Profile. */
describe('customerTabOf', () => {
  it('opens Profile for the bare address and Activity for ?tab=activity', () => {
    expect(customerTabOf(null)).toBe('profile');
    expect(customerTabOf('activity')).toBe('activity');
    expect(customerTabOf('profile')).toBe('profile');
  });

  it('opens a contributed tab the address names while that tab is visible', () => {
    expect(customerTabOf('loyalty.points', ['loyalty.points'])).toBe('loyalty.points');
  });

  it('opens Profile for an unknown id, or a contributed one nobody may see now', () => {
    expect(customerTabOf('orders')).toBe('profile');
    expect(customerTabOf('loyalty.points')).toBe('profile');
    expect(customerTabOf('loyalty.points', [])).toBe('profile');
    expect(customerTabOf('', ['loyalty.points'])).toBe('profile');
  });
});
