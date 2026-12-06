import { describe, expect, it } from 'vitest';
import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { DEFAULT_TAB_ID, PROJECT_TABS } from './tabs.js';

/**
 * The Project detail's record-tab host declaration
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7, RT10 item 7; data-model §1;
 * FR-024; WP-8).
 *
 * The kit reserves the declaration's ids, not {@link PROJECT_TABS}, and the declaration spells them
 * out as literals (the contract-surface derivation reads them), so the two must not drift: a tab
 * added here, or renamed, changes the declaration in the same merge request, and this test is what
 * says so. The screen redirects no retired alias.
 */
describe('the project.detail.tabs host declaration', () => {
  const host = RECORD_TAB_HOSTS['project.detail.tabs'];

  it('is projects’', () => {
    expect(host.hostModule).toBe('projects');
  });

  it('reserves exactly the ids of PROJECT_TABS, in their order', () => {
    expect([...host.reservedIds]).toEqual(PROJECT_TABS.map((tab) => tab.id));
  });

  it('lands an unknown or hidden ?tab= on the screen’s default tab', () => {
    expect(host.defaultTab).toBe(DEFAULT_TAB_ID);
  });
});
