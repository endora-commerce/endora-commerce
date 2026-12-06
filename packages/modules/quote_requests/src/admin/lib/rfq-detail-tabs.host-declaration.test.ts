import { describe, expect, it } from 'vitest';
import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { DEFAULT_RFQ_TAB, RFQ_TAB_IDS } from './rfq-detail-tabs.js';

/**
 * The quote request detail's record-tab host declaration
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7, RT10 item 7; data-model §1;
 * FR-024; WP-7).
 *
 * The kit reserves the declaration's ids, not the screen's constants, so the two must not drift: a
 * tab the screen adds, or retires into an alias it still redirects, changes its declaration in the
 * same merge request, and this test is what says so.
 */
describe('the quote_request.detail.tabs host declaration', () => {
  const host = RECORD_TAB_HOSTS['quote_request.detail.tabs'];

  it('is quote_requests’', () => {
    expect(host.hostModule).toBe('quote_requests');
  });

  it('reserves exactly the screen’s own tab ids', () => {
    expect([...host.reservedIds]).toEqual([...RFQ_TAB_IDS]);
  });

  it('lands an unknown or hidden ?tab= on the screen’s default tab', () => {
    expect(host.defaultTab).toBe(DEFAULT_RFQ_TAB);
  });
});
