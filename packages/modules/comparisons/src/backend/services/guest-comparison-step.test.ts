import { describe, expect, it, vi } from 'vitest';
import { createGuestComparisonStep } from './guest-comparison-step.js';

const signIn = { customerAccountId: 'c1', organizationId: null, salesChannelId: null };

describe('the guest comparison at sign-in (#3096)', () => {
  it('adopts the comparison the `compare_token` cookie names', async () => {
    const adoptAnonymousComparison = vi.fn(async () => undefined);
    await createGuestComparisonStep({ adoptAnonymousComparison }).run({ ...signIn, cookies: { compare_token: 't1' } });
    expect(adoptAnonymousComparison).toHaveBeenCalledWith('c1', 't1');
  });

  it('asks nothing when the visitor compared nothing', async () => {
    const adoptAnonymousComparison = vi.fn(async () => undefined);
    await createGuestComparisonStep({ adoptAnonymousComparison }).run({ ...signIn, cookies: { b2b_cart_anon: 'a' } });
    expect(adoptAnonymousComparison).not.toHaveBeenCalled();
  });
});
