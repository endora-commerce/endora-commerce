import { describe, expect, it } from 'vitest';
import { leftBehind } from '../../helpers/shared-rows.js';

/** Issue #3449 — what `teardownBackendServer` refuses to leave for the files after it. */
describe('leftBehind', () => {
  const before = new Map([
    ['return status received', true],
    ['return status of an earlier file', false],
  ]);

  it('is empty when the file put everything back', () => {
    expect(leftBehind(before, new Map(before))).toEqual([]);
  });

  it('names a row the file added, and one of the platform it removed', () => {
    const after = new Map([
      ['return status of an earlier file', false],
      ['content of the e-mail order_confirmation in en-US (Custom)', false],
    ]);
    expect(leftBehind(before, after)).toEqual([
      'added: content of the e-mail order_confirmation in en-US (Custom)',
      'removed: return status received',
    ]);
  });

  it('allows a reset that clears a row the platform did not seed', () => {
    expect(leftBehind(before, new Map([['return status received', true]]))).toEqual([]);
  });
});
