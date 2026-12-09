/**
 * The audit-state rule for social sign-in links (`specs/conventions/audit-state.md`
 * §5, D-288, issue #470). An `MfaSocialIdentity` row is `@GlobalEntity`, but a
 * customer's link is **about** a customer account, which is tenant-scoped — so
 * `mfa.social_link` / `mfa.social_unlink` on a `customer_account` carry the
 * provider, the link row's id, when it was linked and the names of the fields the
 * Command wrote, never the e-mail address or the provider-side subject.
 *
 * An admin's link is about an `AdminUser`, a platform-global record, which §5
 * leaves outside the rule: its entry keeps the e-mail address the provider
 * reported, as before.
 *
 * Each Command runs through the **real** `CommandBus` with a recording audit
 * port; the EntityManager is an in-memory stand-in, because what is under test
 * is what the Command hands the bus, not SQL.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import type { MfaSubjectRef } from '@endora-commerce/contracts';
import { MfaSocialIdentity } from '../entities/mfa-social-identity.entity.js';
import { MFA_ADMIN_SOCIAL_LINK_AUDIT_KEYS, MFA_SOCIAL_LINK_AUDIT_KEYS } from './social-link-audit-state.js';
import { SocialLinkService } from './social-link-service.js';

const ADMIN = '00000000-0000-4000-8000-0000000004a1';
const CUSTOMER = randomUUID();
const EMAIL = 's470@example.test';
const OTHER_EMAIL = 's470-other@example.test';
const SUB = 'S470-SUB';
const OTHER_SUB = 'S470-SUB-OTHER';
const SENTINELS = [EMAIL, OTHER_EMAIL, SUB, OTHER_SUB] as const;

const WRITTEN_FIELDS = ['email', 'provider', 'providerSubject'];

type Row = Record<string, unknown>;

/** Enough of MikroORM's surface for the two Commands, over one table. */
class FakeEm {
  readonly rows: Row[] = [];

  #matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, wanted]) => row[key] === wanted);
  }

  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    return Object.assign(new entity(), data);
  }

  seed(data: Partial<MfaSocialIdentity>): MfaSocialIdentity {
    const row = this.create(MfaSocialIdentity, data);
    this.rows.push(row as unknown as Row);
    return row;
  }

  persist(row: object): this {
    if (!this.rows.includes(row as Row)) this.rows.push(row as Row);
    return this;
  }

  remove(row: object): this {
    const index = this.rows.indexOf(row as Row);
    if (index >= 0) this.rows.splice(index, 1);
    return this;
  }

  async findOne(_entity: unknown, where: Row): Promise<Row | null> {
    return this.rows.find((row) => this.#matches(row, where)) ?? null;
  }

  async find(_entity: unknown, where: Row): Promise<Row[]> {
    return this.rows.filter((row) => this.#matches(row, where));
  }

  async flush(): Promise<void> {}

  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }

  fork(): this {
    return this;
  }
}

function harness() {
  const em = new FakeEm();
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('a Command records through recordWithin');
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const commandBus = new CommandBus({ em } as never, audit as never, events as never);
  // A password on record, so an unlink of the only link goes through.
  const passwordState = { passwordSetAt: async () => new Date('2026-01-01T00:00:00Z') };
  const service = new SocialLinkService(() => em as never, commandBus, passwordState as never);
  return { em, entries, service };
}

function run<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN, 'mfa social link audit-state sentinel test', fn);
}

const customer: MfaSubjectRef = { subjectType: 'customer', subjectId: CUSTOMER };
const admin: MfaSubjectRef = { subjectType: 'admin', subjectId: ADMIN };

describe('social sign-in link entries name the identity, never its e-mail, for a customer account (#470)', () => {
  it('mfa.social_link on a customer account records the provider and the field names only', async () => {
    const h = harness();
    await run(() => h.service.link(customer, { provider: 'google', providerSubject: SUB, email: EMAIL }));

    expectNoAuditValues(h.entries, SENTINELS);
    const [entry] = h.entries;
    expect(entry).toMatchObject({ action: 'mfa.social_link', objectType: 'customer_account', objectId: CUSTOMER });
    const row = h.em.rows[0]!;
    expect(entry?.stateBefore ?? null).toBeNull();
    expect(entry?.stateAfter).toEqual({
      id: row.id,
      provider: 'google',
      linkedAt: (row.linkedAt as Date).toISOString(),
      changedFields: WRITTEN_FIELDS,
    });
  });

  it('mfa.social_unlink on a customer account records the provider and the field names only', async () => {
    const h = harness();
    const target = h.em.seed({ subjectType: 'customer', subjectId: CUSTOMER, provider: 'google', providerSubject: SUB, email: EMAIL });
    h.em.seed({
      subjectType: 'customer',
      subjectId: CUSTOMER,
      provider: 'microsoft',
      providerSubject: OTHER_SUB,
      email: OTHER_EMAIL,
    });
    await run(() => h.service.unlink(customer, 'google'));

    expectNoAuditValues(h.entries, SENTINELS);
    const [entry] = h.entries;
    expect(entry).toMatchObject({ action: 'mfa.social_unlink', objectType: 'customer_account', objectId: CUSTOMER });
    expect(entry?.stateBefore).toEqual({
      id: target.id,
      provider: 'google',
      linkedAt: target.linkedAt.toISOString(),
      changedFields: WRITTEN_FIELDS,
    });
    expect(entry?.stateAfter ?? null).toBeNull();
    expect(h.em.rows.map((row) => row.provider)).toEqual(['microsoft']);
  });

  it('an admin link keeps the e-mail address: an AdminUser is a platform-global record', async () => {
    const h = harness();
    await run(() => h.service.link(admin, { provider: 'microsoft', providerSubject: SUB, email: EMAIL }));
    await run(() => h.service.unlink(admin, 'microsoft'));

    expect(h.entries.map((entry) => [entry.action, entry.objectType])).toEqual([
      ['mfa.social_link', 'admin_user'],
      ['mfa.social_unlink', 'admin_user'],
    ]);
    expect(h.entries[0]?.stateAfter).toMatchObject({ provider: 'microsoft', email: EMAIL, changedFields: WRITTEN_FIELDS });
    expect(h.entries[1]?.stateBefore).toMatchObject({ provider: 'microsoft', email: EMAIL, changedFields: WRITTEN_FIELDS });
    // The provider-side subject is not an id of a platform record: it stays out on both arms.
    expectNoAuditValues(h.entries, [SUB]);
  });

  it('records no key outside the allowlist on either arm', async () => {
    const h = harness();
    h.em.seed({ subjectType: 'customer', subjectId: CUSTOMER, provider: 'microsoft', providerSubject: OTHER_SUB, email: OTHER_EMAIL });
    await run(() => h.service.link(customer, { provider: 'google', providerSubject: SUB, email: EMAIL }));
    await run(() => h.service.unlink(customer, 'google'));
    await run(() => h.service.link(admin, { provider: 'google', providerSubject: SUB, email: EMAIL }));
    await run(() => h.service.unlink(admin, 'google'));

    expect(h.entries).toHaveLength(4);
    for (const entry of h.entries) {
      const allowed = entry.objectType === 'admin_user' ? MFA_ADMIN_SOCIAL_LINK_AUDIT_KEYS : MFA_SOCIAL_LINK_AUDIT_KEYS;
      for (const key of [...Object.keys(entry.stateBefore ?? {}), ...Object.keys(entry.stateAfter ?? {})]) {
        expect(allowed, `${entry.action} on ${entry.objectType}: ${key}`).toContain(key);
      }
    }
    expect(MFA_SOCIAL_LINK_AUDIT_KEYS.has('email')).toBe(false);
  });
});
