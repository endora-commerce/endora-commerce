/**
 * Federated sign-in resolves a provider identity to an account the way the
 * password sign-in does: a blocked customer account is refused, before any link
 * is written or any history entry recorded, and the account's organisation
 * travels with the answer so the second-factor policy can be resolved for it.
 *
 * A customer identity is resolved by its stored link (`provider`, `sub`) first.
 * The e-mail address the provider reports only ever decides whether a new
 * account may be created; it never joins the identity to an existing one.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { SocialIdentityService, type SocialIdentityDeps } from './social-identity-service.js';
import type { OAuthIdentity } from './oauth-provider-service.js';

const IDENTITY: OAuthIdentity = {
  provider: 'google',
  sub: 'sub-1',
  email: 'buyer@example.com',
  emailVerified: true,
};

/** The OAuth transaction's channel: the store the sign-in was started on. */
const ON_B = { salesChannelId: 'channel-b' };

/** A stored link, as `mfa_social_identities` holds it. */
interface StoredLink {
  id?: string;
  subjectType: 'customer' | 'admin';
  subjectId: string;
  provider: string;
  providerSubject: string;
  email: string;
  lastUsedAt?: Date | null;
}

function harness(
  deps: Partial<SocialIdentityDeps>,
  admitsNewAccount: (salesChannelId: string | null) => Promise<boolean> = async () => true,
  stored: StoredLink | null = null,
): {
  service: SocialIdentityService;
  persisted: unknown[];
  audited: unknown[];
} {
  const persisted: unknown[] = [];
  const audited: unknown[] = [];
  const em = {
    findOne: async (_entity: unknown, where: { id?: string; provider?: string; providerSubject?: string }) =>
      stored &&
      ((where.id !== undefined && where.id === stored.id) ||
        (where.provider === stored.provider && where.providerSubject === stored.providerSubject))
        ? stored
        : null,
    create: (entity: new () => object, data: object) => Object.assign(new entity(), data),
    persist: (row: unknown) => {
      persisted.push(row);
    },
    flush: async () => undefined,
  } as unknown as EntityManager;
  // Runs a Command's write on `em` and notes the entry it would record; what the
  // entry holds is `social-identity-commands.test.ts`'s subject.
  const commandBus = {
    run: async <T>(command: Command<T>) => {
      const outcome = await command.run({
        em,
        actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' },
      });
      audited.push({ action: command.action, objectType: command.objectType, objectId: command.objectId });
      return outcome.result;
    },
  } as unknown as CommandBus;
  const service = new SocialIdentityService(
    () => em,
    {
      resolveCustomerByEmail: async () => null,
      resolveCustomerById: async () => null,
      autoCreateCustomer: async () => null,
      resolveAdminByEmail: async () => null,
      ...deps,
    } as SocialIdentityDeps,
    commandBus,
    { admitsNewAccount },
  );
  return { service, persisted, audited };
}

describe('SocialIdentityService.signInCustomer', () => {
  it('refuses a blocked customer account and records no link', async () => {
    const autoCreateCustomer = vi.fn(async () => ({ id: 'other' }));
    const { service, persisted, audited } = harness({
      resolveCustomerByEmail: async () => ({ id: 'c1', organizationId: 'o1', blocked: true }),
      autoCreateCustomer,
    });

    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({ ok: false, reason: 'blocked' });
    expect(persisted).toEqual([]);
    expect(audited).toEqual([]);
    // A blocked account is an account: it is never answered by creating another.
    expect(autoCreateCustomer).not.toHaveBeenCalled();
  });

  it('refuses an unlinked identity whose e-mail belongs to an account, and writes nothing', async () => {
    const autoCreateCustomer = vi.fn(async () => ({ id: 'other' }));
    const { service, persisted, audited } = harness({
      resolveCustomerByEmail: async () => ({ id: 'c1', organizationId: 'o1', blocked: false }),
      autoCreateCustomer,
    });

    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({ ok: false, reason: 'link_required' });
    expect(persisted).toEqual([]);
    expect(audited).toEqual([]);
    expect(autoCreateCustomer).not.toHaveBeenCalled();
  });

  it('answers an auto-created account with the organisation it was created in', async () => {
    const { service } = harness({
      autoCreateCustomer: async () => ({ id: 'c2', organizationId: 'o2' }),
    });

    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({
      ok: true,
      subjectId: 'c2',
      organizationId: 'o2',
    });
  });
});

describe('SocialIdentityService.signInCustomer — the started-on channel (feature 154, D6)', () => {
  it('creates the account for the channel the sign-in was started on', async () => {
    const autoCreateCustomer = vi.fn(async () => ({ id: 'c2', organizationId: 'o2' }));
    const admits = vi.fn(async () => true);
    const { service } = harness({ autoCreateCustomer }, admits);

    await service.signInCustomer(IDENTITY, ON_B);

    expect(admits).toHaveBeenCalledWith('channel-b');
    expect(autoCreateCustomer).toHaveBeenCalledWith('buyer@example.com', {
      salesChannelId: 'channel-b',
    });
  });

  it('refuses to create an account on a channel closed to anonymous visitors', async () => {
    const autoCreateCustomer = vi.fn(async () => ({ id: 'c2', organizationId: 'o2' }));
    const { service, persisted, audited } = harness({ autoCreateCustomer }, async () => false);

    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({
      ok: false,
      reason: 'sales_channel_sign_in_required',
    });
    expect(autoCreateCustomer).not.toHaveBeenCalled();
    expect(persisted).toEqual([]);
    expect(audited).toEqual([]);
  });

  // Issue #789 (from #785) — `autoCreate` answers null only when personal (org-less)
  // registration is off on the started-on channel, so the refusal names that, not a missing account.
  it('names a channel with personal registration off when no account may be created', async () => {
    const { service, persisted, audited } = harness({ autoCreateCustomer: async () => null });

    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({
      ok: false,
      reason: 'registration_disabled_in_channel',
    });
    expect(persisted).toEqual([]);
    expect(audited).toEqual([]);
  });

  it('refuses to create an account when the sign-in was started on no channel', async () => {
    const autoCreateCustomer = vi.fn(async () => ({ id: 'c2', organizationId: 'o2' }));
    const admits = vi.fn(async () => true);
    const { service } = harness({ autoCreateCustomer }, admits);

    expect(await service.signInCustomer(IDENTITY, { salesChannelId: null })).toEqual({
      ok: false,
      reason: 'sales_channel_sign_in_required',
    });
    expect(autoCreateCustomer).not.toHaveBeenCalled();
  });

  it('does not ask about the channel for a linked account', async () => {
    const admits = vi.fn(async () => false);
    const { service } = harness(
      { resolveCustomerById: async () => ({ id: 'c1', organizationId: 'o1', blocked: false }) },
      admits,
      { subjectType: 'customer', subjectId: 'c1', provider: 'google', providerSubject: 'sub-1', email: 'x@example.com' },
    );

    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({
      ok: true,
      subjectId: 'c1',
      organizationId: 'o1',
    });
    // Whether the existing account may use the store is the assignment rule's
    // answer, which the callback asks next.
    expect(admits).not.toHaveBeenCalled();
  });
});

describe('SocialIdentityService.signInCustomer — the stored link decides', () => {
  const LINKED: StoredLink = {
    id: 'link-1',
    subjectType: 'customer',
    subjectId: 'c1',
    provider: 'google',
    providerSubject: 'sub-1',
    email: 'old-address@example.com',
  };

  it('signs a linked identity into its account, whatever the e-mail claim says', async () => {
    const resolveCustomerByEmail = vi.fn(async () => ({ id: 'someone-else', organizationId: 'o9', blocked: false }));
    const resolveCustomerById = vi.fn(async () => ({ id: 'c1', organizationId: 'o1', blocked: false }));
    const link = { ...LINKED };
    const { service, persisted } = harness({ resolveCustomerByEmail, resolveCustomerById }, undefined, link);

    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({ ok: true, subjectId: 'c1', organizationId: 'o1' });
    expect(resolveCustomerById).toHaveBeenCalledWith('c1');
    expect(resolveCustomerByEmail).not.toHaveBeenCalled();
    expect(persisted).toEqual([]);
    expect(link.lastUsedAt).toBeInstanceOf(Date);
    // The provider reported another address: the link takes it, through its Command.
    expect(link.email).toBe(IDENTITY.email);
  });

  it('signs a linked identity in when the provider does not mark the e-mail verified', async () => {
    const { service } = harness(
      { resolveCustomerById: async () => ({ id: 'c1', organizationId: null, blocked: false }) },
      undefined,
      { ...LINKED },
    );
    expect(await service.signInCustomer({ ...IDENTITY, emailVerified: false }, ON_B)).toEqual({
      ok: true,
      subjectId: 'c1',
      organizationId: null,
    });
  });

  it('refuses a linked identity whose account is blocked', async () => {
    const { service } = harness(
      { resolveCustomerById: async () => ({ id: 'c1', organizationId: 'o1', blocked: true }) },
      undefined,
      { ...LINKED },
    );
    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({ ok: false, reason: 'blocked' });
  });

  it('refuses an identity linked to an administrator account', async () => {
    const autoCreateCustomer = vi.fn(async () => ({ id: 'c2', organizationId: 'o2' }));
    const { service, persisted } = harness({ autoCreateCustomer }, undefined, {
      ...LINKED,
      subjectType: 'admin',
      subjectId: 'a1',
    });
    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({ ok: false, reason: 'linked_elsewhere' });
    expect(autoCreateCustomer).not.toHaveBeenCalled();
    expect(persisted).toEqual([]);
  });

  it('refuses a linked identity whose account no longer exists', async () => {
    const { service } = harness({ resolveCustomerById: async () => null }, undefined, { ...LINKED });
    expect(await service.signInCustomer(IDENTITY, ON_B)).toEqual({ ok: false, reason: 'no_account' });
  });

  it('links the identity to an account it creates', async () => {
    const { service, persisted, audited } = harness({
      autoCreateCustomer: async () => ({ id: 'c2', organizationId: 'o2' }),
    });
    await service.signInCustomer(IDENTITY, ON_B);
    expect(persisted).toEqual([
      expect.objectContaining({ subjectType: 'customer', subjectId: 'c2', provider: 'google', providerSubject: 'sub-1' }),
    ]);
    expect(audited).toEqual([expect.objectContaining({ action: 'mfa.social_account_created', objectId: 'c2' })]);
  });
});

describe('SocialIdentityService.signInAdmin', () => {
  it('answers with no organisation — administrators belong to none', async () => {
    const { service } = harness({ resolveAdminByEmail: async () => ({ id: 'a1' }) });
    expect(await service.signInAdmin(IDENTITY)).toEqual({
      ok: true,
      subjectId: 'a1',
      organizationId: null,
    });
  });
});

describe('SocialIdentityService.signInCustomer — the account language (#652, D-292)', () => {
  it('creates the account with the language of the page the sign-in was started on', async () => {
    const autoCreateCustomer = vi.fn(async () => ({ id: 'c2', organizationId: 'o2' }));
    const { service } = harness({ autoCreateCustomer });

    await service.signInCustomer(IDENTITY, { ...ON_B, preferredLanguage: 'en-US' });

    expect(autoCreateCustomer).toHaveBeenCalledWith('buyer@example.com', {
      salesChannelId: 'channel-b',
      preferredLanguage: 'en-US',
    });
  });
});
