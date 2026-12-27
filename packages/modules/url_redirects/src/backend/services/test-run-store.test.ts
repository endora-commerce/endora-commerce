import { describe, expect, it } from 'vitest';
import { URL_REDIRECT_LIVE_OUTCOMES } from '@endora-commerce/contracts';
import { readOutcome, storedOutcome } from './test-run-store.js';

describe('a live row with no expected address in its column (issue #3131)', () => {
  it('is stored within the outcomes the column takes, and read back as it was reported', () => {
    for (const outcome of URL_REDIRECT_LIVE_OUTCOMES) {
      const compared = outcome === 'pass' || outcome === 'fail';
      const row = { outcome: storedOutcome(outcome), expectedUrl: compared ? '/new' : null, hops: outcome === 'redirected' ? 1 : 0, finalStatus: outcome === 'gone' ? 410 : 200, errorCode: outcome === 'not_an_address' ? 'not_an_address' : null };
      expect(['pass', 'fail', 'loop', 'too_many_hops', 'left_allowed_hosts', 'restricted_not_checked', 'error']).toContain(row.outcome);
      expect(readOutcome(row)).toBe(outcome);
    }
  });
});
