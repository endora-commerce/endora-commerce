import { describe, expect, it } from 'vitest';
import { shownPendingEffects } from './pending-effects.js';

/**
 * Issue #3841 — which outstanding follow-ups the admin order screen warns about. A `stock.consume`
 * that only waits for `inventory` to come back is not work outstanding while the module is off:
 * every sent order would carry the warning. The row stays, and runs when the module is back.
 */
const consume = { effect: 'stock.consume' as const, blockedOn: 'inventory', attempts: 0 };
const release = { effect: 'stock.release' as const, blockedOn: 'inventory', attempts: 0 };

describe('shownPendingEffects', () => {
  it('leaves out a consume that waits for inventory while the module is absent', () => {
    expect(shownPendingEffects([consume], { inventoryPresent: false })).toEqual([]);
    expect(shownPendingEffects([{ ...consume, blockedOn: null }], { inventoryPresent: false })).toEqual([]);
  });

  it('still shows a release that waits for inventory, as on master', () => {
    expect(shownPendingEffects([release, consume], { inventoryPresent: false })).toEqual([release]);
  });

  it('shows a consume queued while inventory is present', () => {
    const queued = { ...consume, blockedOn: null };
    expect(shownPendingEffects([queued], { inventoryPresent: true })).toEqual([queued]);
  });

  it('shows a consume that failed, also once inventory is off', () => {
    const failed = { ...consume, attempts: 2 };
    expect(shownPendingEffects([failed], { inventoryPresent: false })).toEqual([failed]);
    expect(shownPendingEffects([failed], { inventoryPresent: true })).toEqual([failed]);
  });
});
