import { describe, expect, it } from 'vitest';
import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { DEFAULT_TAB_ID, OPPORTUNITY_TAB_IDS } from './tabs.js';

/**
 * The Opportunity screen's record-tab host declaration
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7, RT10
 * item 7; data-model §1; FR-021, FR-024).
 *
 * The kit reserves the declaration's ids, not the screen's constants, so the
 * two must not drift: a tab this screen adds or retires changes its
 * declaration in the same merge request, and this test is what says so.
 */
describe('the opportunity.detail.tabs host declaration', () => {
  const host = RECORD_TAB_HOSTS['opportunity.detail.tabs'];

  it('is crm’s', () => {
    expect(host.hostModule).toBe('crm');
  });

  it('reserves exactly the screen’s own tab ids', () => {
    expect([...host.reservedIds]).toEqual([...OPPORTUNITY_TAB_IDS]);
  });

  it('lands an unknown or hidden ?tab= on the screen’s default tab', () => {
    expect(host.defaultTab).toBe(DEFAULT_TAB_ID);
  });
});
