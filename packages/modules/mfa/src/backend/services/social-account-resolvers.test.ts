import { describe, expect, it, vi } from 'vitest';
import type { AdminUserRecord, CustomerSocialLoginPort } from '@endora-commerce/contracts';
import { createSocialAccountResolvers } from './social-account-resolvers.js';

const customer = { id: 'c1', organizationId: null, blocked: true };

function resolvers(admin: Partial<AdminUserRecord> | null = null) {
  const customers = {
    resolveByEmail: vi.fn(async () => customer),
    resolveById: vi.fn(async () => customer),
    autoCreate: vi.fn(async () => null),
  } satisfies CustomerSocialLoginPort;
  const findByEmail = vi.fn(async () => admin as AdminUserRecord | null);
  return { customers, findByEmail, deps: createSocialAccountResolvers(customers, { findByEmail }) };
}

describe('the accounts a social sign-in may end in (#3110)', () => {
  it('passes the customer questions on as they are, a blocked account included', async () => {
    const { customers, deps } = resolvers();
    expect(await deps.resolveCustomerByEmail('a@example.test')).toEqual(customer);
    expect(await deps.resolveCustomerById('c1')).toEqual(customer);
    const context = { salesChannelId: 's1', preferredLanguage: 'pl' };
    expect(await deps.autoCreateCustomer('a@example.test', context)).toBeNull();
    expect(customers.autoCreate).toHaveBeenCalledWith('a@example.test', context);
  });

  it('answers an active administrator only, and asks for undeleted ones', async () => {
    const active = resolvers({ id: 'a1', status: 'active' });
    expect(await active.deps.resolveAdminByEmail('a@example.test')).toEqual({ id: 'a1' });
    expect(active.findByEmail).toHaveBeenCalledWith('a@example.test', { activeOnly: true });
    expect(await resolvers({ id: 'a1', status: 'disabled' as never }).deps.resolveAdminByEmail('a@example.test')).toBeNull();
    expect(await resolvers(null).deps.resolveAdminByEmail('a@example.test')).toBeNull();
  });
});
