/**
 * Issue #2474 — the link a federated sign-in writes runs as a Command, which
 * records the sign-in's one audit entry through the Command Bus's
 * `recordWithin`, never a hand-written `record`:
 *
 * - an administrator's sign-in: `mfa.social_linked` on the admin user, on every
 *   sign-in, as before. An `AdminUser` is platform-global, so the state may
 *   keep the e-mail address the provider reported (`audit-state.md` §5);
 * - a sign-in that creates a customer account: `mfa.social_account_created` on
 *   the new customer account, recording names only — the link's id, the
 *   provider, when it was linked and the fields written, never the e-mail
 *   address or the provider-side subject.
 *
 * A refused sign-in, and a sign-in through an identity a customer already
 * linked, record nothing, as before.
 *
 * Each Command runs through the **real** `CommandBus` with a recording audit
 * port; the EntityManager is an in-memory stand-in.
 */
import { describe, expect, it, vi } from 'vitest';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { MfaSocialIdentity } from '../entities/mfa-social-identity.entity.js';
import { MFA_ADMIN_SOCIAL_LINK_AUDIT_KEYS, MFA_SOCIAL_LINK_AUDIT_KEYS } from './social-link-audit-state.js';
import { SocialIdentityService, type SocialIdentityDeps } from './social-identity-service.js';
import type { OAuthIdentity } from './oauth-provider-service.js';

const ADMIN = '00000000-0000-4000-8000-0000000004a1';
const CUSTOMER = '00000000-0000-4000-8000-0000000004c1';
const EMAIL = 's470@example.test';
const OTHER_EMAIL = 's470-other@example.test';
const SUB = 'S470-SUB';

type Row = Record<string, unknown>;

class FakeEm {
  readonly rows: Row[] = [];

  #matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, wanted]) => row[key] === wanted);
  }

  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    return Object.assign(new entity(), data);
  }

  persist(row: object): this {
    if (!this.rows.includes(row as Row)) this.rows.push(row as Row);
    return this;
  }

  async findOne(_entity: unknown, where: Row): Promise<Row | null> {
    return this.rows.find((row) => this.#matches(row, where)) ?? null;
  }

  async flush(): Promise<void> {}

  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }

  fork(): this {
    return this;
  }
}

function harness(deps: Partial<SocialIdentityDeps> = {}) {
  const em = new FakeEm();
  const entries: RecordAuditInput[] = [];
  const record = vi.fn(async () => {
    throw new Error('a Command records through recordWithin');
  });
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record,
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const commandBus = new CommandBus({ em } as never, audit as never, events as never);
  const service = new SocialIdentityService(
    () => em as never,
    {
      resolveCustomerByEmail: async () => null,
      resolveCustomerById: async () => null,
      autoCreateCustomer: async () => ({ id: CUSTOMER, organizationId: null }),
      resolveAdminByEmail: async () => ({ id: ADMIN }),
      ...deps,
    } as SocialIdentityDeps,
    commandBus,
    { admitsNewAccount: async () => true },
  );
  return { em, entries, record, service };
}

function run<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScope('mfa social sign-in Command test', fn);
}

function identity(email = EMAIL): OAuthIdentity {
  return { provider: 'google', sub: SUB, email, emailVerified: true };
}

describe('a federated sign-in writes its link as a Command (#2474)', () => {
  it('an administrator’s sign-in records mfa.social_linked on the admin user, each time', async () => {
    const h = harness();
    await run(() => h.service.signInAdmin(identity()));
    await run(() => h.service.signInAdmin(identity(OTHER_EMAIL)));

    expect(h.entries.map((entry) => [entry.action, entry.objectType, entry.objectId])).toEqual([
      ['mfa.social_linked', 'admin_user', ADMIN],
      ['mfa.social_linked', 'admin_user', ADMIN],
    ]);
    expect(h.record).not.toHaveBeenCalled();
    const row = h.em.rows[0]!;
    expect(h.em.rows).toHaveLength(1);
    expect(h.entries[0]?.stateAfter).toEqual({
      id: row['id'],
      provider: 'google',
      email: EMAIL,
      linkedAt: (row['linkedAt'] as Date).toISOString(),
      changedFields: ['email', 'lastUsedAt', 'provider', 'providerSubject', 'subjectId', 'subjectType'],
    });
    expect(h.entries[1]?.stateAfter).toMatchObject({ email: OTHER_EMAIL, changedFields: ['email', 'lastUsedAt'] });
    // The provider-side subject is not an id of a platform record.
    expectNoAuditValues(h.entries, [SUB]);
    for (const entry of h.entries) {
      for (const key of Object.keys(entry.stateAfter ?? {})) expect(MFA_ADMIN_SOCIAL_LINK_AUDIT_KEYS).toContain(key);
    }
  });

  it('a sign-in that creates a customer account records mfa.social_account_created, names only', async () => {
    const h = harness();
    expect(await run(() => h.service.signInCustomer(identity(), { salesChannelId: 'channel-a' }))).toMatchObject({
      ok: true,
      subjectId: CUSTOMER,
    });

    expect(h.entries.map((entry) => [entry.action, entry.objectType, entry.objectId])).toEqual([
      ['mfa.social_account_created', 'customer_account', CUSTOMER],
    ]);
    expect(h.record).not.toHaveBeenCalled();
    expectNoAuditValues(h.entries, [EMAIL, SUB]);
    const row = h.em.rows[0]!;
    expect(row).toMatchObject({ subjectType: 'customer', subjectId: CUSTOMER, providerSubject: SUB, email: EMAIL });
    expect(h.entries[0]?.stateAfter).toEqual({
      id: row['id'],
      provider: 'google',
      linkedAt: (row['linkedAt'] as Date).toISOString(),
      changedFields: ['email', 'lastUsedAt', 'provider', 'providerSubject', 'subjectId', 'subjectType'],
    });
    for (const key of Object.keys(h.entries[0]?.stateAfter ?? {})) expect(MFA_SOCIAL_LINK_AUDIT_KEYS).toContain(key);
  });

  it('a customer signing in through their link with a changed provider e-mail records mfa.social_link_refreshed, names only', async () => {
    const h = harness({
      resolveCustomerById: async () => ({ id: CUSTOMER, organizationId: null, blocked: false }),
    });
    const link = h.em.create(MfaSocialIdentity, {
      subjectType: 'customer',
      subjectId: CUSTOMER,
      provider: 'google',
      providerSubject: SUB,
      email: EMAIL,
    });
    h.em.persist(link);

    expect(await run(() => h.service.signInCustomer(identity(OTHER_EMAIL), { salesChannelId: 'channel-a' }))).toMatchObject({
      ok: true,
      subjectId: CUSTOMER,
    });
    expect(h.entries.map((entry) => [entry.action, entry.objectType, entry.objectId])).toEqual([
      ['mfa.social_link_refreshed', 'customer_account', CUSTOMER],
    ]);
    expect(h.record).not.toHaveBeenCalled();
    expect(h.entries[0]?.stateBefore ?? null).toBeNull();
    expect(h.entries[0]?.stateAfter).toEqual({ id: link.id, provider: 'google', changedFields: ['email'] });
    expectNoAuditValues(h.entries, [EMAIL, OTHER_EMAIL, SUB]);
    for (const key of Object.keys(h.entries[0]?.stateAfter ?? {})) expect(MFA_SOCIAL_LINK_AUDIT_KEYS).toContain(key);
    expect(link.email).toBe(OTHER_EMAIL);
    expect(link.lastUsedAt).toBeInstanceOf(Date);
  });

  it('a customer signing in through their link with the same e-mail only marks it used, with no entry', async () => {
    const h = harness({
      resolveCustomerById: async () => ({ id: CUSTOMER, organizationId: null, blocked: false }),
    });
    const link = h.em.create(MfaSocialIdentity, {
      subjectType: 'customer',
      subjectId: CUSTOMER,
      provider: 'google',
      providerSubject: SUB,
      email: EMAIL,
    });
    h.em.persist(link);

    await run(() => h.service.signInCustomer(identity(), { salesChannelId: 'channel-a' }));
    expect(h.entries).toEqual([]);
    expect(link.email).toBe(EMAIL);
    expect(link.lastUsedAt).toBeInstanceOf(Date);
  });

  it('a refused sign-in and a sign-in through an existing customer link record nothing', async () => {
    const h = harness({ resolveAdminByEmail: async () => null });
    expect(await run(() => h.service.signInAdmin(identity()))).toEqual({ ok: false, reason: 'no_account' });

    h.em.persist(
      h.em.create(MfaSocialIdentity, {
        subjectType: 'customer',
        subjectId: CUSTOMER,
        provider: 'google',
        providerSubject: SUB,
        email: EMAIL,
      }),
    );
    const linked = harness({
      resolveCustomerById: async () => ({ id: CUSTOMER, organizationId: null, blocked: false }),
    });
    linked.em.persist(h.em.rows[0]!);
    expect(await run(() => linked.service.signInCustomer(identity(), { salesChannelId: 'channel-a' }))).toMatchObject({
      ok: true,
    });
    expect([...h.entries, ...linked.entries]).toEqual([]);
  });
});
