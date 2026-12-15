import type { EntityManager } from '@mikro-orm/postgresql';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CustomerAccountReadPort } from '@endora-commerce/contracts';
import { ApiKeyService, type ApiKeyBindingPorts } from './api-key-service.js';

/**
 * A key bound to a customer account acts as that account, so it authenticates
 * only while the account is active. A blocked, deleted or anonymised account —
 * or one that is gone, or one that now belongs to another organization — makes
 * the key answer exactly as an unknown or revoked one: `null`, which every gate
 * turns into the same 401.
 */

const TOKEN = 'sk_live_bound-account-test-token';
const ACCOUNT_ID = '00000000-0000-4000-8000-0000000000ac';

type AccountState = {
  blockedAt: Date | null;
  deletedAt: Date | null;
  anonymizedAt: Date | null;
} | null;

function serviceFor(options: { bound: boolean; account: AccountState; accountOrganizationId?: string }) {
  const row = {
    id: 'key-1',
    keyHash: createHash('sha256').update(TOKEN, 'utf8').digest('hex'),
    status: 'active',
    scopes: ['orders:read'],
    expiresAt: null,
    lastUsedAt: null as Date | null,
    organizationId: options.bound ? '00000000-0000-4000-8000-0000000000aa' : null,
    salesChannelId: options.bound ? '00000000-0000-4000-8000-0000000000ab' : null,
    customerAccountId: options.bound ? ACCOUNT_ID : null,
  };
  const lookups: string[] = [];
  const em = {
    findOne: async () => row,
    flush: async () => undefined,
  } as unknown as EntityManager;
  const customerAccounts = {
    findById: async (id: string) => {
      lookups.push(id);
      return options.account === null
        ? null
        : { id, organizationId: options.accountOrganizationId ?? row.organizationId, ...options.account };
    },
  } as unknown as CustomerAccountReadPort;
  const service = new ApiKeyService(
    () => em,
    { organizations: {}, customerAccounts } as unknown as ApiKeyBindingPorts,
    {
      run: async () => {
        throw new Error('authenticating a key runs no Command');
      },
    },
    // Spec 202: authenticate never consults the issuer restriction; an unrestricted one fills the slot.
    { isRestricted: async () => false },
    { warn: () => undefined },
  );
  return { service, row, lookups };
}

const active = { blockedAt: null, deletedAt: null, anonymizedAt: null };

describe('ApiKeyService.authenticate — the bound account must be active', () => {
  it('resolves a bound key whose account is active', async () => {
    const { service, lookups } = serviceFor({ bound: true, account: active });
    await expect(service.authenticate(TOKEN)).resolves.toMatchObject({
      apiKeyId: 'key-1',
      customerAccountId: ACCOUNT_ID,
    });
    expect(lookups).toEqual([ACCOUNT_ID]);
  });

  it.each([
    ['blocked', { ...active, blockedAt: new Date() }],
    ['deleted', { ...active, deletedAt: new Date() }],
    ['anonymised', { ...active, deletedAt: new Date(), anonymizedAt: new Date() }],
    ['gone', null],
  ] as const)('refuses a bound key whose account is %s, without stamping it as used', async (_label, account) => {
    const { service, row } = serviceFor({ bound: true, account });
    await expect(service.authenticate(TOKEN)).resolves.toBeNull();
    expect(row.lastUsedAt).toBeNull();
  });

  it('refuses a bound key whose account now belongs to another organization', async () => {
    const { service, row } = serviceFor({
      bound: true,
      account: active,
      accountOrganizationId: '00000000-0000-4000-8000-0000000000ff',
    });
    await expect(service.authenticate(TOKEN)).resolves.toBeNull();
    expect(row.lastUsedAt).toBeNull();
  });

  it('asks nothing about an account for an unbound key', async () => {
    const { service, lookups } = serviceFor({ bound: false, account: null });
    await expect(service.authenticate(TOKEN)).resolves.toMatchObject({ apiKeyId: 'key-1', customerAccountId: null });
    expect(lookups).toEqual([]);
  });
});
