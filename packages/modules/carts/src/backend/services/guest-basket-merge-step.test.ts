import { describe, expect, it, vi } from 'vitest';
import type { CartMergeOutcome } from '@endora-commerce/contracts';

vi.mock('@endora-commerce/platform/kernel', () => ({ getResolvedChannel: () => ({ id: 'request-channel' }) }));

const { createGuestBasketMergeStep } = await import('./guest-basket-merge-step.js');

const outcome: CartMergeOutcome = { outcome: 'merged', movedLineCount: 1, summedLineCount: 0, destinationCartId: 'cart-1' };
const signIn = { customerAccountId: 'c1', organizationId: 'o1' };

describe('the guest basket at sign-in (#3096)', () => {
  it.each([
    [null, 'request-channel'],
    ['started-on', 'started-on'],
  ])('merges the basket the cookie names, on the sign-in’s channel (%s)', async (salesChannelId, expected) => {
    const mergeAnonymousIntoCustomer = vi.fn(async () => outcome);
    const step = createGuestBasketMergeStep({ mergeAnonymousIntoCustomer });
    expect(await step.run({ ...signIn, salesChannelId, cookies: { b2b_cart_anon: 'a1' } })).toEqual({ cartMerge: outcome });
    expect(mergeAnonymousIntoCustomer).toHaveBeenCalledWith('a1', { ...signIn, salesChannelId: expected });
  });

  it('asks nothing when the visitor had no basket', async () => {
    const mergeAnonymousIntoCustomer = vi.fn(async () => outcome);
    const step = createGuestBasketMergeStep({ mergeAnonymousIntoCustomer });
    expect(await step.run({ ...signIn, salesChannelId: null, cookies: {} })).toBeUndefined();
    expect(mergeAnonymousIntoCustomer).not.toHaveBeenCalled();
  });
});
