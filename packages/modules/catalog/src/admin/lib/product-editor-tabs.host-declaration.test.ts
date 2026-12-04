import { describe, expect, it } from 'vitest';
import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { DEFAULT_TAB_ID, REMOVED_TABS, TAB_IDS } from './product-editor-tabs.js';

/**
 * The product editor's record-tab host declaration
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7, RT10 item 7; data-model §1;
 * FR-024; WP-3, T023).
 *
 * The kit reserves the declaration's ids, not the editor's constants, so the two must not drift: a
 * tab the editor adds, or retires into an alias it still redirects, changes its declaration in the
 * same merge request, and this test is what says so.
 */
describe('the product.editor.tabs host declaration', () => {
  const host = RECORD_TAB_HOSTS['product.editor.tabs'];

  it('is catalog’s', () => {
    expect(host.hostModule).toBe('catalog');
  });

  it('reserves exactly the editor’s own tab ids and its retired aliases', () => {
    expect([...host.reservedIds]).toEqual([...TAB_IDS, ...Object.keys(REMOVED_TABS)]);
  });

  it('lands an unknown or hidden ?tab= on the editor’s default tab', () => {
    expect(host.defaultTab).toBe(DEFAULT_TAB_ID);
  });
});
