import { describe, expect, it, vi } from 'vitest';
import type { ResolvedPromotionCode } from '@endora-commerce/contracts';
import { CartCouponCheck } from './cart-coupon-check.js';

/** The rule the cart read, the approver's decision and placement share: does a stored coupon still count. */
const LINE = { id: 'l1', productId: 'p1', unitPrice: '100.0000', quantity: 1 };
const cart = { appliedPromotionCode: 'SPRING', organizationId: 'org-1' };

function harness(promotion: Partial<ResolvedPromotionCode> | null) {
  const taxRates = vi.fn(async () => new Map([['simple' as const, 0.23]]));
  const findAccount = vi.fn(async (id: string) => (id === 'customer-1' ? { customerGroupId: 'own-group' } : null));
  const findOrganization = vi.fn(async (id: string) => ({ customerGroupId: `${id}-group` }));
  const resolveByCode = vi.fn(async () => promotion as ResolvedPromotionCode | null);
  const check = new CartCouponCheck({ resolveByCode }, taxRates, {
    findByIds: async () => [{ id: 'p1', type: 'simple' }] as never,
  }, { customerAccounts: { findById: findAccount } as never, organizations: { findById: findOrganization } as never });
  return { check, taxRates, resolveByCode, findAccount, findOrganization };
}

describe('CartCouponCheck', () => {
  it('asks nothing for a cart without a coupon', async () => {
    const { check, resolveByCode } = harness(null);
    expect(await check.dropped({ appliedPromotionCode: null }, [LINE])).toBeNull();
    expect(resolveByCode).not.toHaveBeenCalled();
  });

  it.each([
    ['no live promotion', null, 'invalid_code'],
    ['one that ended', { validUntil: new Date('2020-01-01') }, 'expired'],
    ['one that has not started', { validFrom: new Date('2999-01-01') }, 'expired'],
    ['one its channel does not offer', { refusal: 'wrong_channel' }, 'wrong_channel'],
    ['one for another organization', { organizationId: 'org-2', refusal: 'usage_limit_reached' }, 'wrong_organization'],
    ['one for another customer group', { customerGroupId: 'org-2-group' }, 'wrong_customer_group'],
    ['one used up', { refusal: 'usage_limit_reached' }, 'usage_limit_reached'],
    ['a minimum above the gross', { minCartSubtotal: '123.01' }, 'below_min_spend'],
  ] as const)('drops a code of %s', async (_name, promotion, reason) => {
    expect(await harness(promotion as never).check.dropped(cart, [LINE])).toEqual({ code: 'SPRING', reason });
  });

  it('asks for the buyer whose usage counts: the payer’s organization on its terms, the cart’s own account and channel', async () => {
    const { check, resolveByCode } = harness({ refusal: null });
    const own = { ...cart, customerAccountId: 'customer-1', salesChannelId: 'channel-1' };
    const buyer = { customerAccountId: 'customer-1', salesChannelId: 'channel-1' };
    expect(await check.dropped(own, [LINE])).toBeNull();
    expect(resolveByCode).toHaveBeenLastCalledWith('SPRING', { ...buyer, organizationId: 'org-1' });
    await check.dropped({ ...own, buyingForTerms: 'payer', buyingForOrganizationId: 'payer-1' }, [LINE]);
    expect(resolveByCode).toHaveBeenLastCalledWith('SPRING', { ...buyer, organizationId: 'payer-1' });
  });

  it.each([
    ['the account’s own group, before its organization’s', { customerAccountId: 'customer-1' }, 'own-group'],
    ['the organization’s group, when the account has none', { customerAccountId: 'customer-2' }, 'org-1-group'],
    ['the payer’s group on its terms', { customerAccountId: 'customer-1', buyingForTerms: 'payer', buyingForOrganizationId: 'payer-1' }, 'payer-1-group'],
  ] as const)('keeps a coupon meant for %s', async (_name, owner, customerGroupId) => {
    expect(await harness({ customerGroupId }).check.dropped({ ...cart, ...owner }, [LINE])).toBeNull();
    expect(await harness({ customerGroupId: 'other' }).check.dropped({ ...cart, ...owner }, [LINE])).toMatchObject({ reason: 'wrong_customer_group' });
  });

  it('keeps a coupon meant for the payer’s organization on its terms, and reads no group for a coupon meant for none', async () => {
    const { check, findAccount, findOrganization } = harness({ organizationId: 'payer-1' });
    expect(await check.dropped({ ...cart, buyingForTerms: 'payer', buyingForOrganizationId: 'payer-1' }, [LINE])).toBeNull();
    expect(findAccount).not.toHaveBeenCalled();
    expect(findOrganization).not.toHaveBeenCalled();
  });

  it('compares the minimum with the gross, at rates it reads for the payer whose terms apply', async () => {
    const { check, taxRates } = harness({ minCartSubtotal: '123.00' } as never);
    expect(await check.dropped({ ...cart, buyingForTerms: 'payer', buyingForOrganizationId: 'payer-1' }, [LINE])).toBeNull();
    expect(taxRates).toHaveBeenCalledExactlyOnceWith({ organizationId: 'payer-1', productTypes: ['simple'] });
  });

  it('uses the rates the caller has, and keeps the coupon when the caller could not read them', async () => {
    const { check, taxRates } = harness({ minCartSubtotal: '123.00' } as never);
    expect(await check.dropped(cart, [LINE], new Map([['l1', 0]]))).toEqual({ code: 'SPRING', reason: 'below_min_spend' });
    expect(await check.dropped(cart, [LINE], null)).toBeNull();
    expect(taxRates).not.toHaveBeenCalled();
  });
});
