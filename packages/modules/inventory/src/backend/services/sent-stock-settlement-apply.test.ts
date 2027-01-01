import { describe, expect, it } from 'vitest';
import { decideSettledItem, type SettledItemFacts } from './sent-stock-settlement-apply.js';

/**
 * Issue #3898, part 2 — what the apply does with one stored item, under the locks: act only when
 * nothing the preview relied on has moved.
 */
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 12, minute));
const AS_OF = at(30);

function facts(overrides: Partial<SettledItemFacts> = {}): SettledItemFacts {
  return {
    stored: { outcome: 'consume', reason: 'nothing_since_sent', units: 3, countedLevelId: 'r1', reservedLevelId: 'r1' },
    open: true,
    now: { outcome: 'consume', countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: null, runCompletedAt: null },
    countedOnHand: 10,
    asOf: AS_OF,
    ...overrides,
  };
}

describe('decideSettledItem (issue #3898)', () => {
  it('acts on a consume and a free that nothing moved', () => {
    expect(decideSettledItem(facts())).toBe('done');
    expect(
      decideSettledItem(facts({ stored: { outcome: 'free', reason: 'run_snapshot_after_sent', units: 3, countedLevelId: 'r1', reservedLevelId: 'r1' }, now: { outcome: 'free', countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: null, runCompletedAt: at(10) } })),
    ).toBe('done');
  });

  it('skips an allocation no longer open, and an item that settles nothing', () => {
    expect(decideSettledItem(facts({ open: false }))).toBe('skipped');
    const listed = { outcome: 'listed' as const, reason: 'on_hand_short' as const, units: 3, countedLevelId: 'r1', reservedLevelId: 'r1' };
    const asListed = { outcome: 'listed' as const, countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: null, runCompletedAt: null };
    expect(decideSettledItem(facts({ stored: listed, now: asListed }))).toBe('skipped');
    expect(
      decideSettledItem(facts({ stored: { ...listed, outcome: 'left_to_run', reason: 'left_to_stock_run' }, now: { ...asListed, outcome: 'left_to_run' } })),
    ).toBe('skipped');
  });

  it('marks an item that settles nothing but is found otherwise now: it is never acted on', () => {
    const listed = { outcome: 'listed' as const, reason: 'counted_by_hand_after_sent' as const, units: 3, countedLevelId: 'r1', reservedLevelId: 'r1' };
    expect(decideSettledItem(facts({ stored: listed }))).toBe('changed_since_preview');
  });

  it('takes a short row`s consume found again as it was: the guard weighs the whole settlement, not one batch', () => {
    const short = { outcome: 'listed' as const, reason: 'on_hand_short' as const, units: 3, countedLevelId: 'r1', reservedLevelId: 'r1' };
    expect(decideSettledItem(facts({ stored: short }))).toBe('skipped');
    expect(
      decideSettledItem(facts({ stored: short, now: { outcome: 'free', countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: null, runCompletedAt: null } })),
    ).toBe('changed_since_preview');
  });

  it('leaves an item whose outcome is another one now', () => {
    expect(decideSettledItem(facts({ now: { outcome: 'listed', countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: null, runCompletedAt: null } }))).toBe('changed_since_preview');
  });

  it('leaves an item whose row a count or a run wrote after the preview', () => {
    expect(decideSettledItem(facts({ now: { outcome: 'consume', countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: at(31), runCompletedAt: null } }))).toBe('changed_since_preview');
    expect(decideSettledItem(facts({ now: { outcome: 'consume', countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: null, runCompletedAt: at(40) } }))).toBe('changed_since_preview');
    // Before it is what the preview saw.
    expect(decideSettledItem(facts({ now: { outcome: 'consume', countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: at(29), runCompletedAt: null } }))).toBe('done');
  });

  it('leaves an item whose rows are other rows now: the stock mode moved', () => {
    expect(decideSettledItem(facts({ now: { outcome: 'consume', countedLevelId: 'r2', reservedLevelId: 'r1', lastCountWrite: null, runCompletedAt: null } }))).toBe('changed_since_preview');
    expect(decideSettledItem(facts({ now: { outcome: 'consume', countedLevelId: 'r1', reservedLevelId: null, lastCountWrite: null, runCompletedAt: null } }))).toBe('changed_since_preview');
  });

  it('leaves a consume whose row holds fewer pieces than it takes now', () => {
    expect(decideSettledItem(facts({ countedOnHand: 2 }))).toBe('changed_since_preview');
    expect(decideSettledItem(facts({ countedOnHand: 3 }))).toBe('done');
  });

  describe('a free the operator confirmed (operator_confirmed)', () => {
    const CONFIRMED = at(40);
    const confirmed = { outcome: 'free' as const, reason: 'operator_confirmed' as const, units: 3, countedLevelId: 'r1', reservedLevelId: 'r1', confirmedAt: CONFIRMED };
    const stillListed = { outcome: 'listed' as const, countedLevelId: 'r1', reservedLevelId: 'r1', lastCountWrite: at(35), runCompletedAt: null };

    it('is applied while the row is still a listed case and nothing was counted since the confirmation', () => {
      // The hand count before the confirmation is what made it listed: the operator answered it.
      expect(decideSettledItem(facts({ stored: confirmed, now: stillListed }))).toBe('done');
    });

    it('is left when a count or a run reached the row after the confirmation', () => {
      expect(decideSettledItem(facts({ stored: confirmed, now: { ...stillListed, lastCountWrite: at(41) } }))).toBe('changed_since_preview');
      expect(decideSettledItem(facts({ stored: confirmed, now: { ...stillListed, runCompletedAt: at(41) } }))).toBe('changed_since_preview');
    });

    it('is left when the rules no longer list it, or on other rows, or when it is no longer open', () => {
      expect(decideSettledItem(facts({ stored: confirmed, now: { ...stillListed, outcome: 'consume' } }))).toBe('changed_since_preview');
      expect(decideSettledItem(facts({ stored: confirmed, now: { ...stillListed, reservedLevelId: 'r2' } }))).toBe('changed_since_preview');
      expect(decideSettledItem(facts({ stored: confirmed, now: stillListed, open: false }))).toBe('skipped');
    });

    it('is never taken for a confirmation without its moment', () => {
      const { confirmedAt: _dropped, ...unstamped } = confirmed;
      expect(decideSettledItem(facts({ stored: unstamped, now: stillListed }))).toBe('changed_since_preview');
    });

    it('never needs the pieces on hand: it takes none', () => {
      expect(decideSettledItem(facts({ stored: confirmed, now: stillListed, countedOnHand: 0 }))).toBe('done');
    });

    it('takes a consume under the lock as it was for a line listed because on hand held too few pieces', () => {
      // The short rule weighs the whole settlement, so one batch finds the line's consume again.
      const short = { ...confirmed, listedReason: 'on_hand_short' as const };
      expect(decideSettledItem(facts({ stored: short, now: { ...stillListed, outcome: 'consume' }, countedOnHand: 0 }))).toBe('done');
      expect(decideSettledItem(facts({ stored: short, now: stillListed }))).toBe('done');
      // Every other fact is still checked.
      expect(decideSettledItem(facts({ stored: short, now: { ...stillListed, outcome: 'consume', lastCountWrite: at(41) } }))).toBe('changed_since_preview');
      expect(decideSettledItem(facts({ stored: short, now: { ...stillListed, outcome: 'consume', reservedLevelId: 'r2' } }))).toBe('changed_since_preview');
      expect(decideSettledItem(facts({ stored: short, now: { ...stillListed, outcome: 'free' } }))).toBe('changed_since_preview');
    });

    it('does not take a consume as it was for a line listed for any other reason', () => {
      const counted = { ...confirmed, listedReason: 'counted_by_hand_after_sent' as const };
      expect(decideSettledItem(facts({ stored: counted, now: { ...stillListed, outcome: 'consume' } }))).toBe('changed_since_preview');
    });
  });
});
