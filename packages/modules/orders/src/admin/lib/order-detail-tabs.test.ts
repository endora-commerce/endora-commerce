import { describe, expect, it } from 'vitest';
import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { DEFAULT_ORDER_TAB, ORDER_TAB_IDS, orderTabOf } from './order-detail-tabs.js';

/**
 * The order detail's record-tab host declaration
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7, RT10 item 7; data-model §1;
 * FR-024; WP-4, T033).
 *
 * The kit reserves the declaration's ids, not the screen's constants, so the two must not drift: a
 * tab this screen adds, or retires into an alias it still redirects, changes its declaration in the
 * same merge request, and this test is what says so.
 */
describe('the order.detail.tabs host declaration', () => {
  const host = RECORD_TAB_HOSTS['order.detail.tabs'];

  it('is orders’', () => {
    expect(host.hostModule).toBe('orders');
  });

  it('reserves exactly the screen’s own tab ids', () => {
    expect([...host.reservedIds]).toEqual([...ORDER_TAB_IDS]);
  });

  it('lands an unknown or hidden ?tab= on the screen’s default tab', () => {
    expect(host.defaultTab).toBe(DEFAULT_ORDER_TAB);
  });
});

/** `?tab=` → the selected tab (RT12, FR-013, FR-014): an own tab, a visible contributed one, else Overview. */
describe('orderTabOf', () => {
  const both = { payment: true, delivery: true };
  const neither = { payment: false, delivery: false };

  it('opens Overview for the bare address and an own tab for its id', () => {
    expect(orderTabOf(null, both)).toBe('overview');
    expect(orderTabOf('overview', both)).toBe('overview');
    expect(orderTabOf('payment', both)).toBe('payment');
    expect(orderTabOf('delivery', both)).toBe('delivery');
    expect(orderTabOf('comments', neither)).toBe('comments');
  });

  it('opens Overview for Payment while nothing fills it (Z15)', () => {
    expect(orderTabOf('payment', neither)).toBe('overview');
  });

  it('opens Overview for Delivery without the shipments module (#3845)', () => {
    expect(orderTabOf('delivery', { payment: true, delivery: false })).toBe('overview');
  });

  it('opens a contributed tab the address names while that tab is visible', () => {
    expect(orderTabOf('complaints.claims', both, ['complaints.claims'])).toBe('complaints.claims');
  });

  it('opens Overview for an unknown id, or a contributed one nobody may see now', () => {
    expect(orderTabOf('history', both)).toBe('overview');
    expect(orderTabOf('complaints.claims', both)).toBe('overview');
    expect(orderTabOf('complaints.claims', both, [])).toBe('overview');
    expect(orderTabOf('', both, ['complaints.claims'])).toBe('overview');
  });
});
