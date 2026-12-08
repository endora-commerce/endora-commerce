import { describe, expect, it } from 'vitest';
import { channelStatusWriteOutcome } from './website-rule.service.js';

/**
 * Spec 202 FR-092, FR-093 (Q1 A), research R-11 — what one channel-status write on a governed
 * channel means: the first write after admission is exempt only while it starts from the
 * effective status admission recorded; otherwise a move to active is a reactivation.
 */
describe('channelStatusWriteOutcome', () => {
  const fresh = (admittedStatus: 'active' | 'inactive' | null) => ({ seen: false, admittedStatus });

  it('the first write after admission from the recorded status is exempt, even inactive → active (Q1 A)', () => {
    expect(channelStatusWriteOutcome(fresh('inactive'), 'inactive', 'active')).toBe('exempt');
    expect(channelStatusWriteOutcome(fresh('active'), 'active', 'inactive')).toBe('exempt');
  });

  it('a first write from a status other than the recorded one is ordinary: to active is a reactivation (R-11)', () => {
    // admitted active → bulk inactive (not hooked) → editor active
    expect(channelStatusWriteOutcome(fresh('active'), 'inactive', 'active')).toBe('reactivation');
  });

  it('a first write from another status, toward inactive, is neither', () => {
    expect(channelStatusWriteOutcome(fresh('inactive'), 'active', 'inactive')).toBe('none');
  });

  it('an unknown recorded status (a row from before R-11) never exempts', () => {
    expect(channelStatusWriteOutcome(fresh(null), 'inactive', 'active')).toBe('reactivation');
    expect(channelStatusWriteOutcome(fresh(null), 'active', 'inactive')).toBe('none');
  });

  it('after the first write (seen), or with no admission row, only a move to active counts', () => {
    const seen = { seen: true, admittedStatus: 'inactive' as const };
    expect(channelStatusWriteOutcome(seen, 'inactive', 'active')).toBe('reactivation');
    expect(channelStatusWriteOutcome(seen, 'active', 'inactive')).toBe('none');
    expect(channelStatusWriteOutcome(seen, 'active', 'active')).toBe('none');
    expect(channelStatusWriteOutcome(undefined, 'inactive', 'active')).toBe('reactivation');
    expect(channelStatusWriteOutcome(undefined, 'inactive', 'inactive')).toBe('none');
  });
});
