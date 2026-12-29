import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProductReviewRequestConsentState } from '@endora-commerce/contracts';

/**
 * Issue #2681 — the review-request consent moved onto the checkout section host, and a shop's
 * unchanged 0.117.0 copy of the checkout page still imports `readCheckoutConsent` and
 * `recordCheckoutConsent`. Both stay, and read as they did.
 */
let state: ProductReviewRequestConsentState | 'never';
const reads: string[] = [];
vi.mock('../../lib/api/mutations', () => ({
  apiGetAuthed: async ({ path }: { path: string }) => {
    reads.push(path);
    if (state === 'never') return await new Promise(() => undefined);
    return state;
  },
  apiMutate: async () => ({ data: null }),
}));

const { readCheckoutConsent } = await import('../../lib/reviews/checkout-consent');
const WORDING = { text: 'I agree.', notice: 'Acme Ltd.', privacyPolicyUrl: 'https://acme.test/privacy', textHash: 'a'.repeat(64) };
const scope = (present: boolean) => ({
  session: 'sess',
  ctx: {},
  modules: { isPresent: () => present, presentIds: [], absentIds: [] },
});

afterEach(() => {
  vi.useRealTimers();
  reads.length = 0;
});

describe('readCheckoutConsent, kept for a 0.117.0 checkout page', () => {
  it('answers the wording while it is offered and not yet given', async () => {
    state = { offered: true, active: false, grantedAt: null, source: null, wording: WORDING };
    expect(await readCheckoutConsent(scope(true))).toEqual(WORDING);
    state = { offered: true, active: true, grantedAt: null, source: null, wording: WORDING };
    expect(await readCheckoutConsent(scope(true))).toBeNull();
  });

  it('reads nothing while the module is off', async () => {
    state = { offered: true, active: false, grantedAt: null, source: null, wording: WORDING };
    expect(await readCheckoutConsent(scope(false))).toBeNull();
    expect(reads).toEqual([]);
  });

  it('waits half a second at most', async () => {
    vi.useFakeTimers();
    state = 'never';
    const read = readCheckoutConsent(scope(true));
    await vi.advanceTimersByTimeAsync(500);
    expect(await read).toBeNull();
  });
});
