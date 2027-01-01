/**
 * The audit-state rule for customer accounts (`specs/conventions/audit-state.md`,
 * D-288, issue #470): the platform audit log carries **names and structure** of
 * a customer account, never its values. No history reads those values back out
 * of the audit log, so they are kept nowhere else: the account row holds the
 * current ones.
 *
 * Every write that records an account entry is run against an in-memory
 * EntityManager with a recording audit port. The Commands run through the
 * **real** `CommandBus` — every lifecycle write is one since
 * `specs/186-aggregate-ports/` (#1822), and the two Organization moves since
 * `specs/191-membership-join-requests/` (#1831), which run the membership
 * Command `customer_account.organization.change`.
 */
import { AssertionError } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { OrganizationRecord, OrganizationRoleKind } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { sealedBuyerSelfServiceCallGrants, sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { makeChangeCustomerAccountRoleCommand } from '../commands/customer-account-change-role.command.js';
import type { CustomerAccountRoleCommandDeps, CustomerAccountRoleRow } from '../commands/customer-account-role-rules.js';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { manifest } from '../../manifest.js';
import { prepareCustomerAccountCreate } from '../commands/customer-account-create.command.js';
import { makeRegisterSocialCommand } from '../commands/customer-account-register-social.command.js';
import { CUSTOMER_ACCOUNT_AUDIT_KEYS } from './customer-account-audit-state.js';
import { CustomerAccountCommandService } from './customer-account-command-port.js';
import { CustomerAccountLifecycleWriteService } from './customer-account-lifecycle-ports.js';
import { CustomerAccountMemberWriteService, toCustomerAccountRecord } from './customer-account-ports.js';
import { createMembershipPort } from './membership-port.js';

// ---------------------------------------------------------------------------
// The sentinel assertion. A local copy of `expectNoAuditValues` from
// `@endora-commerce/test-kit/audit` (#1004): this branch is not stacked on it.
// Replace this block with the import once #1004 has merged.
// ---------------------------------------------------------------------------
type Sentinel = string | number;
type AuditState = Pick<RecordAuditInput, 'action' | 'stateBefore' | 'stateAfter'>;

function leaksOf(entries: readonly AuditState[], sentinels: readonly Sentinel[]): string[] {
  const leaks: string[] = [];
  const hit = (text: string, sentinel: Sentinel) =>
    typeof sentinel === 'number' ? text.includes(String(sentinel)) : text.toLowerCase().includes(sentinel.toLowerCase());
  const walk = (value: unknown, path: string): void => {
    if (value === null || value === undefined || value instanceof Date) return;
    if (Array.isArray(value)) return value.forEach((item, index) => walk(item, `${path}[${index}]`));
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        for (const sentinel of sentinels) if (typeof sentinel === 'string' && hit(key, sentinel)) leaks.push(`${path}{${key}}`);
        walk(child, `${path}.${key}`);
      }
      return;
    }
    for (const sentinel of sentinels) {
      if (typeof value === 'number' ? value === sentinel : hit(String(value), sentinel)) {
        leaks.push(`${path} = ${JSON.stringify(value)}`);
      }
    }
  };
  entries.forEach((entry, index) => {
    walk(entry.stateBefore, `[${index}] ${entry.action} stateBefore`);
    walk(entry.stateAfter, `[${index}] ${entry.action} stateAfter`);
  });
  return leaks;
}

function expectNoAuditValues(entries: readonly AuditState[], sentinels: readonly Sentinel[]): void {
  if (entries.length === 0) throw new AssertionError({ message: 'no audit entry to inspect' });
  const leaks = leaksOf(entries, sentinels);
  if (leaks.length > 0) {
    throw new AssertionError({ message: `the audit log carries tenant-scoped values:\n  ${leaks.join('\n  ')}` });
  }
}
// ---------------------------------------------------------------------------

const ADMIN = '00000000-0000-4000-8000-0000000004a1';
const ORG = randomUUID();
const NEW_ORG = randomUUID();
const ROLE = randomUUID();
const NEW_ROLE = randomUUID();
/** 191 T019 — a fresh Organization the account is detached into, its id a sentinel too. */
const DETACHED_ORG = randomUUID();
const DETACHED_ROLE = randomUUID();
const ADMINISTRATOR_ROLE = randomUUID();

const S = {
  email: 's470@example.test',
  emailNew: 's470-new@example.test',
  firstName: 'S470-FIRST',
  firstNameNew: 'S470-FIRST-NEW',
  lastName: 'S470-LAST',
  reason: 'S470-REASON',
  customField: 'S470-CF',
  customFieldNew: 'S470-CF-NEW',
  role: 'S470-ROLE',
  organizationName: 'S470-ORG-NAME',
} as const;

const SENTINELS: readonly Sentinel[] = [...Object.values(S), ORG, NEW_ORG, DETACHED_ORG];

function topLevelKeys(entries: readonly AuditState[]): string[] {
  return [
    ...new Set(entries.flatMap((entry) => [...Object.keys(entry.stateBefore ?? {}), ...Object.keys(entry.stateAfter ?? {})])),
  ].sort();
}

function expectOnlyAllowedKeys(entries: readonly AuditState[]): void {
  expect(topLevelKeys(entries).filter((key) => !CUSTOMER_ACCOUNT_AUDIT_KEYS.has(key))).toEqual([]);
}

type Row = Record<string, unknown>;

/** Enough of MikroORM's EntityManager for these writes, keyed by class name. */
class FakeEm {
  readonly tables = new Map<string, Row[]>();

  table(name: string): Row[] {
    let rows = this.tables.get(name);
    if (!rows) this.tables.set(name, (rows = []));
    return rows;
  }

  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    const row = Object.assign(new entity(), data);
    this.table(entity.name).push(row as Row);
    return row;
  }

  persist(row: object): this {
    const rows = this.table(row.constructor.name);
    if (!rows.includes(row as Row)) rows.push(row as Row);
    return this;
  }

  async findOne(entity: { name: string }, where: Row): Promise<Row | null> {
    return this.table(entity.name).find((row) => Object.entries(where).every(([k, v]) => (row[k] ?? null) === v)) ?? null;
  }

  /** The account's open reset links: none here. */
  async find(): Promise<never[]> {
    return [];
  }

  async flush(): Promise<void> {}

  /** Issue #2211 — the account lock: no administrator is locked beside these accounts. */
  async execute(): Promise<Row[]> {
    return [];
  }

  async refresh(row: object): Promise<object> {
    return row;
  }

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
    record: async (input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  // `specs/189-command-middleware/` D-296.14 — the bus binds the owner's grants;
  // D-296.15 — the port checks its callers' grants. `customers` claims the
  // storefront registration and `organizations` the invitation acceptance, as
  // their manifests list them (issue #2250).
  const owners = (manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action }));
  const grants = sealedBuyerSelfServiceGrants(owners);
  const calls = sealedBuyerSelfServiceCallGrants({
    owners,
    calls: [
      { moduleId: 'customers', action: 'customer_account.register_standalone' },
      { moduleId: 'organizations', action: 'customer_account.create' },
    ],
  });
  const commandBus = new CommandBus({ em } as never, audit as never, events as never, { buyerSelfServiceGrants: grants.registry });
  const noEnrolments = async () => new Set<string>();
  const provision = {
    provisionFor: async () => ({ id: ORG, administratorRoleId: ROLE }),
    // Issue #2146 — company targets only here, so the personal-membership rule allows every write.
    assertMembershipAllowedWithin: async () => undefined,
    // Issue #2234 — the attach's Phase 1: the target `for share`, then its role read again.
    organizationWithin: async () => null,
    findRoleWithin: async (_em: unknown, _organizationId: string, roleId: string) => ({ id: roleId, kind: 'member', name: null }),
  } as unknown as PersonalOrganizationProvisionApi;
  // Since `specs/186-aggregate-ports/` (#1822) the lifecycle and member writes
  // are the aggregate port's Commands.
  const commands = new CustomerAccountCommandService({
    commandBus,
    emFactory: () => em as never,
    twoFactorEnrolments: noEnrolments,
    // Nobody here holds the Administrator role, so the depletion guard reads nothing more.
    organizationFacts: () => ({
      organization: async () => null,
      isPersonalLocked: async () => false,
      isOwnPersonalOrganization: async () => false,
      findRole: async () => null,
      predefinedRoleId: async () => ADMINISTRATOR_ROLE,
    }),
    personalOrganizations: provision,
    sessions: { destroyAllForCustomer: async () => undefined },
    afterCommit: async (fn) => fn(),
    buyerSelfServiceGrants: {
      create: grants.grantOf('customer_account.create'),
      registerStandalone: grants.grantOf('customer_account.register_standalone'),
    },
    buyerSelfServiceCallChecks: {
      create: calls.checkOf('customer_account.create'),
      registerStandalone: calls.checkOf('customer_account.register_standalone'),
    },
  });
  // `specs/191-membership-join-requests/` (#1831) — the two Organization moves
  // are the membership Command; ORG and NEW_ORG are personal, so no holder lock.
  const membership = createMembershipPort({
    organizationFacts: () => ({
      findRole: async (organizationId: string, roleId: string) =>
        (organizationId === NEW_ORG && roleId === NEW_ROLE) || (organizationId === DETACHED_ORG && roleId === DETACHED_ROLE)
          ? ({ id: roleId, kind: 'member', name: S.role } as never)
          : null,
      predefinedRoleId: async () => NEW_ROLE,
      organization: async (id: string) =>
        ({ id, name: S.organizationName, isPersonal: true, deletedAt: null, mergedIntoOrganizationId: null }) as unknown as OrganizationRecord,
      isPersonalLocked: async () => true,
      isOwnPersonalOrganization: async () => false,
    }),
    // Issue #1407 — NEW_ORG takes this account, so the personal-membership rule allows it.
    personalMembership: () => ({ assertMembershipAllowedWithin: async () => undefined }),
    recordMerge: () => ({ getWithin: async () => null }),
    personalOrganizations: () => ({ provisionFor: async () => ({ id: DETACHED_ORG, administratorRoleId: DETACHED_ROLE }) }),
    toRecord: async (row) => ({ id: row.id }) as never,
    commandBus: () => commandBus,
  });
  const lifecycle = new CustomerAccountLifecycleWriteService({ membership });
  // The attach on the narrow port, deprecated in favour of
  // `membershipPort.detachToPersonal`, is the `customer_account.attach_organization`
  // Command since issue #2474.
  const members = new CustomerAccountMemberWriteService(commandBus as never, noEnrolments, provision);
  return {
    em,
    entries,
    commandBus,
    commands,
    lifecycle,
    members,
    /** What `customers`' `ctx.buyerSelfServiceCallGrant('customer_account.register_standalone')` answers. */
    registration: calls.grantOf('customers', 'customer_account.register_standalone'),
    /** What `organizations`' `ctx.buyerSelfServiceCallGrant('customer_account.create')` answers. */
    invitation: calls.grantOf('organizations', 'customer_account.create'),
    /** What this module's `ctx.buyerSelfServiceGrant('customer_account.register_social')` answers. */
    social: grants.grantOf('customer_account.register_social'),
    provision,
  };
}

function asVisitor<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScope('customer_accounts audit-state sentinel test', fn);
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN, 'customer_accounts audit-state sentinel test', fn);
}

function seedAccount(em: FakeEm, overrides: Partial<CustomerAccount> = {}): CustomerAccount {
  return em.create(CustomerAccount, {
    id: randomUUID(),
    email: S.email,
    firstName: S.firstName,
    lastName: S.lastName,
    passwordHash: 'x',
    organizationId: ORG,
    organizationRoleId: ROLE,
    deletedAt: null,
    blockedAt: null,
    customFieldValues: { risk: S.customField },
    ...overrides,
  } as Partial<CustomerAccount>);
}

describe('customer_accounts audit state carries names, never values (#470)', () => {
  it('customer_account.blocked / .unblocked — the block, never its reason', async () => {
    const h = harness();
    const account = seedAccount(h.em);

    await asAdmin(() => h.commands.block(account.id, { reason: S.reason }));
    await asAdmin(() => h.commands.unblock(account.id));

    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries.map((e) => e.action)).toEqual(['customer_account.blocked', 'customer_account.unblocked']);
    expect(h.entries[0]?.stateAfter).toMatchObject({ blockSource: 'staff', hasBlockReason: true });
    expect(h.entries[1]?.stateBefore).toMatchObject({ hasBlockReason: true });
    expect(h.entries[1]?.stateAfter).toMatchObject({ blockedAt: null, hasBlockReason: false });
    expectOnlyAllowedKeys(h.entries);
  });

  it('customer_account.organization.change — a tenant move by name, with its mode and source (191 T019)', async () => {
    const h = harness();
    const account = seedAccount(h.em);

    await asAdmin(() => h.lifecycle.setOrganization(account.id, NEW_ORG, { actorAdminUserId: ADMIN, organizationRoleId: NEW_ROLE }));
    await asAdmin(() => h.lifecycle.detachToPersonalOrganization(account.id, DETACHED_ORG, { actorAdminUserId: ADMIN, organizationRoleId: ROLE }));

    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries.map((entry) => entry.action)).toEqual(['customer_account.organization.change', 'customer_account.organization.change']);
    for (const entry of h.entries) {
      expect(entry.stateAfter).toMatchObject({ changedFields: ['organizationId', 'organizationRoleId'], source: 'operator' });
    }
    expect(h.entries[0]?.stateAfter).toMatchObject({ organizationRoleId: NEW_ROLE, mode: 'move' });
    expect(h.entries[0]?.stateBefore).toEqual({ organizationRoleId: ROLE });
    expect(h.entries[1]?.stateAfter).toMatchObject({ organizationRoleId: DETACHED_ROLE, mode: 'detach_to_personal' });
    expectOnlyAllowedKeys(h.entries);
  });

  it('customer.custom_fields.update — names the changed keys through the bus', async () => {
    const h = harness();
    const account = seedAccount(h.em);

    await asAdmin(() =>
      h.commands.setCustomFieldValues(account.id, async (current) => ({ ...current, risk: S.customFieldNew, tier: S.customFieldNew })),
    );

    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries[0]?.action).toBe('customer.custom_fields.update');
    expect(h.entries[0]?.stateAfter).toEqual({ changedCustomFields: ['risk', 'tier'], valueChangeId: expect.any(String) });
    expect(account.customFieldValues).toEqual({ risk: S.customFieldNew, tier: S.customFieldNew });
    expectOnlyAllowedKeys(h.entries);
  });

  it('customer_account.register_standalone — no e-mail, name or tenant', async () => {
    const h = harness();

    await asAdmin(() =>
      h.commands.createStandalone({ email: S.email, password: 'S470-pass-word', firstName: S.firstName, lastName: S.lastName }),
    );

    expectNoAuditValues(h.entries, SENTINELS);
    // Issue #2023 — the child `customer_account.create` writes the row and
    // records its entry beside the registration's own.
    expect(h.entries.map((e) => e.action).sort()).toEqual(['customer_account.create', 'customer_account.register_standalone']);
    for (const entry of h.entries) {
      expect(entry.stateAfter).toMatchObject({
        changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
      });
      // Issue #2250 — no call grant, no caller.
      expect(entry.stateAfter).not.toHaveProperty('buyerSelfServiceCaller');
    }
    expectOnlyAllowedKeys(h.entries);
  });

  it('customer_account.register_standalone — a buyer\'s own registration names its caller module (#2250)', async () => {
    const h = harness();

    await asVisitor(() =>
      h.commands.createStandalone(
        { email: S.email, password: 'S470-pass-word', firstName: S.firstName, lastName: S.lastName },
        { buyerSelfService: h.registration },
      ),
    );

    expectNoAuditValues(h.entries, SENTINELS);
    // Issue #2023 — the child entry carries no caller: it inherits the claim.
    expect(h.entries.map((e) => e.action).sort()).toEqual(['customer_account.create', 'customer_account.register_standalone']);
    expect(h.entries.find((e) => e.action === 'customer_account.register_standalone')?.stateAfter).toMatchObject({
      changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
      buyerSelfServiceCaller: 'customers',
    });
    const child = h.entries.find((e) => e.action === 'customer_account.create');
    expect(child?.stateAfter).toMatchObject({
      changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
    });
    expect(child?.stateAfter).not.toHaveProperty('buyerSelfServiceCaller');
    expectOnlyAllowedKeys(h.entries);
  });

  it('customer_account.create — an invitation acceptance names its caller module (#2250)', async () => {
    const h = harness();

    await asVisitor(() =>
      h.commands.create(
        {
          organizationId: ORG,
          email: S.email,
          password: 'S470-pass-word',
          firstName: S.firstName,
          lastName: S.lastName,
          organizationRoleId: ROLE,
        },
        { buyerSelfService: h.invitation },
      ),
    );

    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries.map((e) => e.action)).toEqual(['customer_account.create']);
    expect(h.entries[0]?.stateAfter).toMatchObject({ organizationRoleId: ROLE, buyerSelfServiceCaller: 'organizations' });
    expectOnlyAllowedKeys(h.entries);
  });

  it('customer_account.register_social — no e-mail or tenant, beside its child customer_account.create (#2023)', async () => {
    const h = harness();
    const account = await prepareCustomerAccountCreate(
      { email: S.email, password: 'S470-pass-word', firstName: '', lastName: '', emailVerified: true },
      { toRecord: (row) => toCustomerAccountRecord(row, false), personalMembership: () => h.provision, hash: async () => 'hashed' },
      { passwordChosen: false },
    );

    await asVisitor(() =>
      h.commandBus.run(
        makeRegisterSocialCommand(
          { personalOrganizations: h.provision, buyerSelfService: h.social },
          { account, email: S.email, salesChannelId: randomUUID() },
        ),
      ),
    );

    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries.map((e) => e.action).sort()).toEqual(['customer_account.create', 'customer_account.register_social']);
    for (const entry of h.entries) {
      expect(entry.stateAfter).toMatchObject({ emailVerified: true, organizationRoleId: ROLE });
      expect(entry.stateAfter).not.toHaveProperty('buyerSelfServiceCaller');
    }
    expectOnlyAllowedKeys(h.entries);
  });

  it('customer_account.create / .update_profile / .attach_organization — names only', async () => {
    const h = harness();

    const created = await asAdmin(() =>
      h.commands.create({
        organizationId: ORG,
        email: S.email,
        password: 'S470-pass-word',
        firstName: S.firstName,
        lastName: S.lastName,
        organizationRoleId: ROLE,
      }),
    );
    await asAdmin(() => h.commands.updateProfile(created.id, { email: S.emailNew, firstName: S.firstNameNew }));
    await asAdmin(() => h.members.attachToOrganization(created.id, NEW_ORG, NEW_ROLE));

    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries.map((e) => e.action)).toEqual([
      'customer_account.create',
      'customer_account.update_profile',
      'customer_account.attach_organization',
    ]);
    // Issue #2250 — an operator's create carries no call grant, so no caller.
    expect(h.entries[0]?.stateAfter).not.toHaveProperty('buyerSelfServiceCaller');
    expect(h.entries[1]?.stateAfter).toEqual({ changedFields: ['email', 'firstName'], valueChangeId: expect.any(String) });
    expect(h.entries[2]?.stateAfter).toMatchObject({ changedFields: ['organizationId', 'organizationRoleId'] });
    expectOnlyAllowedKeys(h.entries);
  });

  it('customer_account.change_role — the role by id and kind, never its name', async () => {
    const h = harness();
    const account: CustomerAccountRoleRow = { id: randomUUID(), organizationId: ORG, organizationRoleId: ROLE, deletedAt: null };
    const roles: Array<{ id: string; kind: OrganizationRoleKind; name: string | null }> = [
      { id: ROLE, kind: 'custom', name: 'S470-ROLE-OLD' },
      { id: NEW_ROLE, kind: 'custom', name: S.role },
    ];
    const deps: CustomerAccountRoleCommandDeps = {
      organizationFacts: () => ({
        findRole: async (_org: string, id: string) => roles.find((role) => role.id === id) ?? null,
        predefinedRoleId: async () => randomUUID(),
        organization: async () => null,
      }),
      store: () => ({
        findMember: async () => account,
        lockAccounts: async () => [],
        reload: async () => true,
        save: async () => undefined,
      }),
    } as never;

    await asAdmin(() =>
      h.commandBus.run(
        makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: account.id, roleId: NEW_ROLE } as never),
      ),
    );

    expectNoAuditValues(h.entries, [...SENTINELS, 'S470-ROLE-OLD']);
    expect(h.entries[0]?.stateAfter).toEqual({ customerAccountId: account.id, role: { id: NEW_ROLE, kind: 'custom' } });
    expectOnlyAllowedKeys(h.entries);
  });
});
