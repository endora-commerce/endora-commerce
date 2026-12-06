import { describe, expect, it } from 'vitest';
import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { DEFAULT_ORGANIZATION_TAB, ORGANIZATION_TAB_IDS } from './organization-detail-tabs.js';

/**
 * The organization detail's record-tab host declaration
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7, RT10 item 7; data-model §1;
 * FR-024; WP-5, T043).
 *
 * The kit reserves the declaration's ids, not the screen's constants, so the two must not drift: a
 * tab the screen adds, or retires into an alias it still redirects, changes its declaration in the
 * same merge request, and this test is what says so.
 */
describe('the organization.detail.tabs host declaration', () => {
  const host = RECORD_TAB_HOSTS['organization.detail.tabs'];

  it('is organizations’', () => {
    expect(host.hostModule).toBe('organizations');
  });

  it('reserves exactly the screen’s own tab ids', () => {
    expect([...host.reservedIds]).toEqual([...ORGANIZATION_TAB_IDS]);
  });

  it('lands an unknown or hidden ?tab= on the screen’s default tab', () => {
    expect(host.defaultTab).toBe(DEFAULT_ORGANIZATION_TAB);
  });
});
