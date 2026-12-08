import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type OrganizationRoleKind } from '@endora-commerce/contracts';
import type { Command, CommandContext, CommandOutcome } from '@endora-commerce/platform/commands';
import type {
  AdministratorSet,
  CustomerAccountRoleCommandDeps,
  CustomerAccountRoleRow,
  CustomerAccountRoleStore,
  OrganizationFacts,
} from './customer-account-role-rules.js';
import { makeChangeCustomerAccountRoleCommand } from './customer-account-change-role.command.js';
import { makeRemoveMemberCommand } from './customer-account-remove-member.command.js';
import { makePromoteOrganizationAdminCommand } from './customer-account-promote-admin.command.js';

/**
 * `customer_account.{change_role,remove_member,promote_organization_admin}`
 * (`specs/170-organization-roles/` WP-02b, T041; `contracts/commands-audit-events.md`
 * §2–§3; research R-22, R-29, R-32; FR-005, FR-065).
 *
 * Each Command is run directly — `command.run(ctx)` — against an in-memory
 * account store and role lookup bound to the Command's `em` (issue #1966), so the audit state, the `skipAudit` decision,
 * the lock and the event are read off the outcome exactly as the bus would
 * receive them. The bus itself (one entry, co-transactional, event on commit)
 * is the platform's; the lock's effect against a real database is
 * `backend/test/integration/customer_accounts/last-administrator-lock.test.ts`.
 */

const ORG = '00000000-0000-4000-8000-00000000b001';
const OTHER_ORG = '00000000-0000-4000-8000-00000000b002';

interface Role {
  id: string;
  organizationId: string;
  kind: OrganizationRoleKind;
  name: string | null;
}

class MemoryRoles implements OrganizationFacts {
  readonly roles: Role[] = [];
  /** Each `EntityManager` the facts were bound to, in order (issue #1966). */
  readonly boundTo: unknown[] = [];
  /** How many times the locked personal read was asked. */
  personalReads = 0;
  /** Issue #2234 — the Organization locks, role reads and account locks, in order. */
  readonly steps: string[] = [];
  /** Runs inside the Organization's share lock, as a write another transaction committed first. */
  whileWaitingOnOrganization: (() => void) | null = null;

  constructor() {
    for (const organizationId of [ORG, OTHER_ORG]) {
      this.add(organizationId, 'administrator');
      this.add(organizationId, 'member');
    }
  }

  add(organizationId: string, kind: OrganizationRoleKind, name: string | null = null): Role {
    const role = { id: randomUUID(), organizationId, kind, name };
    this.roles.push(role);
    return role;
  }

  of(organizationId: string, kind: OrganizationRoleKind): Role {
    return this.roles.find((r) => r.organizationId === organizationId && r.kind === kind)!;
  }

  async findRole(organizationId: string, roleId: string) {
    this.steps.push(`role:${roleId}`);
    const role = this.roles.find((r) => r.id === roleId && r.organizationId === organizationId);
    return role ? { id: role.id, kind: role.kind, name: role.name } : null;
  }

  async predefinedRoleId(organizationId: string, kind: 'administrator' | 'member') {
    return this.of(organizationId, kind).id;
  }

  async isPersonalLocked() {
    this.personalReads += 1;
    return false;
  }

  async organization(organizationId: string, lock: 'for_share' | 'none') {
    this.steps.push(`organization:${organizationId}:${lock}`);
    if (lock === 'for_share') this.whileWaitingOnOrganization?.();
    return null;
  }

  async isOwnPersonalOrganization() {
    return false;
  }
}

class MemoryAccounts implements CustomerAccountRoleStore {
  readonly rows = new Map<string, CustomerAccountRoleRow & { blockedAt: Date | null }>();
  /** Every account-lock statement (issue #2211: exactly one per Command). */
  readonly locks: Array<{ subjectId: string; administrators: AdministratorSet | null }> = [];
  /** Runs inside the lock, as a write another transaction committed before it would. */
  beforeLock: (() => void) | null = null;
  /** Issue #2234 — shared with the role facts, so the two orders interleave. */
  steps: string[] = [];

  seed(organizationId: string, organizationRoleId: string, options: { blocked?: boolean; deleted?: boolean } = {}) {
    const row = {
      id: randomUUID(),
      organizationId,
      organizationRoleId,
      deletedAt: options.deleted ? new Date() : null,
      blockedAt: options.blocked ? new Date() : null,
    };
    this.rows.set(row.id, row);
    return row;
  }

  /** The Command's own copy, as the unit of work holds one. */
  async findMember(organizationId: string, customerAccountId: string) {
    const row = this.rows.get(customerAccountId);
    return row && row.organizationId === organizationId && row.deletedAt === null ? { ...row } : null;
  }

  async lockAccounts(subjectId: string, administrators: AdministratorSet | null) {
    this.beforeLock?.();
    this.locks.push({ subjectId, administrators });
    this.steps.push(`accounts:${subjectId}`);
    if (administrators === null) return [];
    return [...this.rows.values()]
      .filter(
        (r) =>
          r.organizationId === administrators.organizationId &&
          r.organizationRoleId === administrators.roleId &&
          r.deletedAt === null &&
          r.blockedAt === null,
      )
      .map((r) => r.id);
  }

  async reload(row: CustomerAccountRoleRow) {
    const stored = this.rows.get(row.id);
    if (!stored) return false;
    Object.assign(row, stored);
    return true;
  }

  async save(row: CustomerAccountRoleRow) {
    this.rows.set(row.id, { ...this.rows.get(row.id)!, ...row });
  }
}

function fixture() {
  const roles = new MemoryRoles();
  const accounts = new MemoryAccounts();
  accounts.steps = roles.steps;
  const deps: CustomerAccountRoleCommandDeps = {
    organizationFacts: (em) => {
      roles.boundTo.push(em);
      return roles;
    },
    store: () => accounts,
  };
  const admin = roles.of(ORG, 'administrator');
  const member = roles.of(ORG, 'member');
  return { roles, accounts, deps, admin, member };
}

/** The bus's transactional `em`; the facts must be bound to this one. */
const BUS_EM = { name: 'the Command’s transactional em' } as unknown as EntityManager;
const ctx = { em: BUS_EM, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'customer' } } as CommandContext;

async function run<T>(command: Command<T>): Promise<CommandOutcome<T>> {
  return command.run(ctx);
}

async function refusal(promise: Promise<unknown>): Promise<{ statusCode: number; code: string }> {
  try {
    await promise;
  } catch (err) {
    return err as { statusCode: number; code: string };
  }
  throw new Error('expected a refusal');
}

describe('customer_account.change_role', () => {
  it('moves the account to the role, writes no legacy enum and audits against the Organization', async () => {
    const { accounts, deps, admin, member } = fixture();
    accounts.seed(ORG, admin.id); // a second administrator, so the first may be demoted
    const target = accounts.seed(ORG, member.id);

    const promote = makeChangeCustomerAccountRoleCommand(deps, {
      organizationId: ORG,
      customerAccountId: target.id,
      roleId: admin.id,
    });
    expect(promote).toMatchObject({ action: 'customer_account.change_role', objectType: 'organization', objectId: ORG });
    const outcome = await run(promote);
    expect(accounts.rows.get(target.id)).toMatchObject({ organizationRoleId: admin.id });
    expect(accounts.rows.get(target.id)).not.toHaveProperty('role');
    expect(outcome.skipAudit).toBeFalsy();
    expect(outcome.before).toEqual({
      customerAccountId: target.id,
      role: { id: member.id, kind: 'member' },
    });
    expect(outcome.after).toEqual({
      customerAccountId: target.id,
      role: { id: admin.id, kind: 'administrator' },
    });
    const event = promote.event?.(outcome.result);
    expect(event?.eventName).toBe('customer_account.organization_role_changed.v1');
    expect(event?.payload).toMatchObject({
      organizationId: ORG,
      customerAccountId: target.id,
      fromRoleId: member.id,
      toRoleId: admin.id,
    });

    const demote = makeChangeCustomerAccountRoleCommand(deps, {
      organizationId: ORG,
      customerAccountId: target.id,
      roleId: member.id,
    });
    await run(demote);
    expect(accounts.rows.get(target.id)).toMatchObject({ organizationRoleId: member.id });
  });

  it('moves the account to a custom role and audits it by id and kind, never by its name (D-288)', async () => {
    const { roles, accounts, deps, member } = fixture();
    const buyer = roles.add(ORG, 'custom', 'Buyer');
    const target = accounts.seed(ORG, member.id);
    const outcome = await run(
      makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: target.id, roleId: buyer.id }),
    );
    expect(accounts.rows.get(target.id)).toMatchObject({ organizationRoleId: buyer.id });
    expect(outcome.after).toEqual({ customerAccountId: target.id, role: { id: buyer.id, kind: 'custom' } });
  });

  it('records nothing and emits nothing when the account already holds the role', async () => {
    const { accounts, deps, member } = fixture();
    const target = accounts.seed(ORG, member.id);
    const command = makeChangeCustomerAccountRoleCommand(deps, {
      organizationId: ORG,
      customerAccountId: target.id,
      roleId: member.id,
    });
    const outcome = await run(command);
    expect(outcome.skipAudit).toBe(true);
    expect(command.event?.(outcome.result)).toBeUndefined();
  });

  it("refuses another Organization's role with not-found (FR-005)", async () => {
    const { roles, accounts, deps, member } = fixture();
    const target = accounts.seed(ORG, member.id);
    const err = await refusal(
      run(
        makeChangeCustomerAccountRoleCommand(deps, {
          organizationId: ORG,
          customerAccountId: target.id,
          roleId: roles.of(OTHER_ORG, 'administrator').id,
        }),
      ),
    );
    expect(err).toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND });
    expect(accounts.rows.get(target.id)?.organizationRoleId).toBe(member.id);
  });

  it('refuses a member of another Organization, and a removed member, with not-found', async () => {
    const { accounts, deps, roles, member } = fixture();
    const elsewhere = accounts.seed(OTHER_ORG, roles.of(OTHER_ORG, 'member').id);
    const removed = accounts.seed(ORG, member.id, { deleted: true });
    for (const customerAccountId of [elsewhere.id, removed.id]) {
      const err = await refusal(
        run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId, roleId: member.id })),
      );
      expect(err).toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND });
    }
  });

  it('refuses demoting the last active administrator, counting under a lock (R-29)', async () => {
    const { accounts, deps, admin, member } = fixture();
    const only = accounts.seed(ORG, admin.id);
    // A blocked administrator cannot act, so it does not keep the Organization administered.
    accounts.seed(ORG, admin.id, { blocked: true });
    const err = await refusal(
      run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: only.id, roleId: member.id })),
    );
    expect(err).toMatchObject({ statusCode: 409, code: ERROR_CODES.CANNOT_DEMOTE_LAST_ADMIN });
    // Issue #2211 — the account and the administrators, in one lock.
    expect(accounts.locks).toEqual([{ subjectId: only.id, administrators: { organizationId: ORG, roleId: admin.id } }]);
    expect(accounts.rows.get(only.id)?.organizationRoleId).toBe(admin.id);
  });

  it('lets one of two active administrators step down', async () => {
    const { accounts, deps, admin, member } = fixture();
    const first = accounts.seed(ORG, admin.id);
    accounts.seed(ORG, admin.id);
    await run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: first.id, roleId: member.id }));
    expect(accounts.rows.get(first.id)?.organizationRoleId).toBe(member.id);
  });
});

describe('customer_account.remove_member', () => {
  it('removes a member and audits against the Organization with the role it held', async () => {
    const { accounts, deps, admin, member } = fixture();
    accounts.seed(ORG, admin.id);
    const target = accounts.seed(ORG, member.id);
    const command = makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: target.id });
    expect(command).toMatchObject({ action: 'customer_account.remove_member', objectType: 'organization', objectId: ORG });
    const outcome = await run(command);
    expect(accounts.rows.get(target.id)?.deletedAt).toBeInstanceOf(Date);
    expect(outcome.before).toEqual({ customerAccountId: target.id, role: { id: member.id, kind: 'member' } });
    expect(outcome.after).toBeNull();
  });

  it('announces the member’s removal as customer_account.deleted.v1', async () => {
    const { accounts, deps, admin, member } = fixture();
    accounts.seed(ORG, admin.id);
    const target = accounts.seed(ORG, member.id);
    const command = makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: target.id });
    const outcome = await run(command);
    expect(command.event?.(outcome.result)).toEqual({
      eventName: 'customer_account.deleted.v1',
      payload: {
        eventId: expect.any(String),
        occurredAt: expect.any(String),
        customerAccountId: target.id,
        organizationId: ORG,
      },
    });
  });

  it('refuses removing the last active administrator under a lock (R-29)', async () => {
    const { accounts, deps, admin } = fixture();
    const only = accounts.seed(ORG, admin.id);
    const err = await refusal(run(makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: only.id })));
    expect(err).toMatchObject({ statusCode: 409, code: ERROR_CODES.CANNOT_REMOVE_LAST_ADMIN });
    expect(accounts.locks).toEqual([{ subjectId: only.id, administrators: { organizationId: ORG, roleId: admin.id } }]);
    expect(accounts.rows.get(only.id)?.deletedAt).toBeNull();
  });

  it('refuses an account that is not a live member of the Organization with not-found', async () => {
    const { deps } = fixture();
    const err = await refusal(run(makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: randomUUID() })));
    expect(err).toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  });
});

describe('customer_account.promote_organization_admin', () => {
  it('assigns the administrator role, audits against the Organization and emits the change', async () => {
    const { accounts, deps, admin, member } = fixture();
    const target = accounts.seed(ORG, member.id);
    const command = makePromoteOrganizationAdminCommand(deps, { organizationId: ORG, customerAccountId: target.id });
    expect(command).toMatchObject({
      action: 'customer_account.promote_organization_admin',
      objectType: 'organization',
      objectId: ORG,
    });
    const outcome = await run(command);
    expect(accounts.rows.get(target.id)).toMatchObject({ organizationRoleId: admin.id });
    expect(accounts.rows.get(target.id)).not.toHaveProperty('role');
    expect(outcome.after).toEqual({ customerAccountId: target.id, role: { id: admin.id, kind: 'administrator' } });
    expect(command.event?.(outcome.result)?.eventName).toBe('customer_account.organization_role_changed.v1');
  });

  it('is idempotent on an account that already holds it', async () => {
    const { accounts, deps, admin } = fixture();
    const target = accounts.seed(ORG, admin.id);
    const command = makePromoteOrganizationAdminCommand(deps, { organizationId: ORG, customerAccountId: target.id });
    const outcome = await run(command);
    expect(outcome.skipAudit).toBe(true);
    expect(command.event?.(outcome.result)).toBeUndefined();
  });
});

describe('the member Commands read the Organization on their own transaction (#1966)', () => {
  it('binds the role reads of each Command to the em the bus handed it, and never asks the personal flag', async () => {
    const { roles, accounts, deps, admin, member } = fixture();
    accounts.seed(ORG, admin.id);
    const demoted = accounts.seed(ORG, admin.id);
    const removed = accounts.seed(ORG, member.id);
    const promoted = accounts.seed(ORG, member.id);

    await run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: demoted.id, roleId: member.id }));
    await run(makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: removed.id }));
    await run(makePromoteOrganizationAdminCommand(deps, { organizationId: ORG, customerAccountId: promoted.id }));

    expect(roles.boundTo).toEqual([BUS_EM, BUS_EM, BUS_EM]);
    // The last-administrator guard of a member Command has no personal exemption.
    expect(roles.personalReads).toBe(0);
  });
});

/**
 * Issue #2211 — the lock order of `lockOrganizations`: the member Commands take
 * one account lock — the subject, with the
 * administrators only when the last-administrator guard applies — and decide
 * on the reloaded row, refusing `409 VERSION_CONFLICT` when its Organization or
 * role moved on while the Command waited.
 */
describe('the member Commands’ lock order (#2211)', () => {
  it('locks only the account when the guard does not apply: a promotion, a member’s role change and removal', async () => {
    const { roles, accounts, deps, admin, member } = fixture();
    const custom = roles.add(ORG, 'custom', 'Buyer');
    accounts.seed(ORG, admin.id);
    const promoted = accounts.seed(ORG, member.id);
    const changed = accounts.seed(ORG, member.id);
    const removed = accounts.seed(ORG, member.id);

    await run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: promoted.id, roleId: admin.id }));
    await run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: changed.id, roleId: custom.id }));
    await run(makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: removed.id }));

    expect(accounts.locks).toEqual([
      { subjectId: promoted.id, administrators: null },
      { subjectId: changed.id, administrators: null },
      { subjectId: removed.id, administrators: null },
    ]);
    expect(roles.personalReads).toBe(0);
  });

  it.each([
    ['moved to another Organization', (row: { organizationId: string }) => (row.organizationId = OTHER_ORG)],
    ['given another role', (row: { organizationRoleId: string }, memberRoleId: string) => (row.organizationRoleId = memberRoleId)],
  ] as const)('refuses 409 VERSION_CONFLICT when the account was %s while the Command waited for its lock', async (_name, change) => {
    for (const command of ['change_role', 'remove_member'] as const) {
      const { roles, accounts, deps, admin, member } = fixture();
      // Issue #2234 — a change to the Command's own target is its no-op, not a
      // conflict: change_role here targets a role the concurrent write does not give.
      const custom = roles.add(ORG, 'custom', 'Buyer');
      accounts.seed(ORG, admin.id);
      const subject = accounts.seed(ORG, admin.id);
      accounts.beforeLock = () => {
        const committed = { ...accounts.rows.get(subject.id)! };
        change(committed as never, member.id);
        accounts.rows.set(subject.id, committed);
      };
      const err = await refusal(
        command === 'change_role'
          ? run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: subject.id, roleId: custom.id }))
          : run(makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: subject.id })),
      );
      expect(err).toMatchObject({ statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT });
      expect(accounts.locks).toHaveLength(1);
    }
  });

  it('answers not-found when the account was removed while remove_member waited for its lock', async () => {
    const { accounts, deps, admin, member } = fixture();
    accounts.seed(ORG, admin.id);
    const subject = accounts.seed(ORG, member.id);
    accounts.beforeLock = () => accounts.rows.set(subject.id, { ...accounts.rows.get(subject.id)!, deletedAt: new Date() });
    const err = await refusal(run(makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: subject.id })));
    expect(err).toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  });

  it('counts the administrators as they are once locked, not as they were read', async () => {
    const { accounts, deps, admin, member } = fixture();
    const subject = accounts.seed(ORG, admin.id);
    const other = accounts.seed(ORG, admin.id);
    // The other administrator is blocked by a write that commits first.
    accounts.beforeLock = () => accounts.rows.set(other.id, { ...accounts.rows.get(other.id)!, blockedAt: new Date() });
    const err = await refusal(
      run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: subject.id, roleId: member.id })),
    );
    expect(err).toMatchObject({ statusCode: 409, code: ERROR_CODES.CANNOT_DEMOTE_LAST_ADMIN });
  });
});

/**
 * Issue #2234 — a Command that changes an existing account's role takes, in
 * Phase 1, the Organization the new role belongs to `for share`, then reads the
 * role again, and only then locks the account: `organization_role.delete`
 * holds that Organization `for update` before it locks any role row, so the
 * role's foreign-key check at flush never waits on it.
 */
describe('the role writers’ Phase 1 (#2234)', () => {
  it('change_role holds the Organization for share and reads the role again before the account lock', async () => {
    const { roles, accounts, deps, member } = fixture();
    const custom = roles.add(ORG, 'custom', 'Buyer');
    const subject = accounts.seed(ORG, member.id);
    await run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: subject.id, roleId: custom.id }));
    expect(roles.steps.slice(0, 4)).toEqual([
      `role:${custom.id}`,
      `organization:${ORG}:for_share`,
      `role:${custom.id}`,
      `accounts:${subject.id}`,
    ]);
  });

  it('promote_organization_admin holds the Organization for share and reads Administrator again before its one account lock', async () => {
    const { roles, accounts, deps, admin, member } = fixture();
    const subject = accounts.seed(ORG, member.id);
    await run(makePromoteOrganizationAdminCommand(deps, { organizationId: ORG, customerAccountId: subject.id }));
    expect(roles.steps.slice(0, 3)).toEqual([`organization:${ORG}:for_share`, `role:${admin.id}`, `accounts:${subject.id}`]);
    expect(accounts.locks).toEqual([{ subjectId: subject.id, administrators: null }]);
  });

  it('remove_member writes no role and locks no Organization', async () => {
    const { roles, accounts, deps, admin, member } = fixture();
    accounts.seed(ORG, admin.id);
    const removed = accounts.seed(ORG, member.id);
    await run(makeRemoveMemberCommand(deps, { organizationId: ORG, customerAccountId: removed.id }));
    expect(roles.steps.filter((step) => step.startsWith('organization:'))).toEqual([]);
  });

  it.each(['change_role', 'promote_organization_admin'] as const)(
    '%s is refused 404 when a role deletion committed while it waited on the Organization, before any account lock',
    async (command) => {
      const { roles, accounts, deps, member } = fixture();
      const custom = roles.add(ORG, 'custom', 'Doomed');
      const subject = accounts.seed(ORG, member.id);
      const target = command === 'change_role' ? custom : roles.of(ORG, 'administrator');
      roles.whileWaitingOnOrganization = () => roles.roles.splice(roles.roles.indexOf(target), 1);
      const err = await refusal(
        run(
          command === 'change_role'
            ? makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: subject.id, roleId: custom.id })
            : makePromoteOrganizationAdminCommand(deps, { organizationId: ORG, customerAccountId: subject.id }),
        ),
      );
      expect(err).toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND, message: 'Organization role not found.' });
      expect(accounts.locks).toEqual([]);
      expect(accounts.rows.get(subject.id)!.organizationRoleId).toBe(member.id);
    },
  );

  it.each(['change_role', 'promote_organization_admin'] as const)(
    '%s answers as its no-op when a concurrent identical write committed while it waited (Phase 3)',
    async (command) => {
      const { accounts, deps, admin, member } = fixture();
      const subject = accounts.seed(ORG, member.id);
      accounts.beforeLock = () => accounts.rows.set(subject.id, { ...accounts.rows.get(subject.id)!, organizationRoleId: admin.id });
      const made =
        command === 'change_role'
          ? makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: subject.id, roleId: admin.id })
          : makePromoteOrganizationAdminCommand(deps, { organizationId: ORG, customerAccountId: subject.id });
      const outcome = await run(made);
      expect(outcome.skipAudit).toBe(true);
      expect(outcome.result).toMatchObject({ fromRoleId: admin.id, toRoleId: admin.id });
      expect(made.event?.(outcome.result)).toBeUndefined();
      expect(accounts.locks).toHaveLength(1);
    },
  );

  it('change_role still refuses 409 VERSION_CONFLICT when the concurrent write gave another role than its own', async () => {
    const { roles, accounts, deps, admin, member } = fixture();
    const custom = roles.add(ORG, 'custom', 'Buyer');
    const subject = accounts.seed(ORG, member.id);
    accounts.beforeLock = () => accounts.rows.set(subject.id, { ...accounts.rows.get(subject.id)!, organizationRoleId: custom.id });
    const err = await refusal(
      run(makeChangeCustomerAccountRoleCommand(deps, { organizationId: ORG, customerAccountId: subject.id, roleId: admin.id })),
    );
    expect(err).toMatchObject({ statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT });
  });

  it('promote_organization_admin refuses 409 VERSION_CONFLICT when the account was moved while it waited', async () => {
    const { accounts, deps, member } = fixture();
    const subject = accounts.seed(ORG, member.id);
    accounts.beforeLock = () => accounts.rows.set(subject.id, { ...accounts.rows.get(subject.id)!, organizationId: OTHER_ORG });
    const err = await refusal(run(makePromoteOrganizationAdminCommand(deps, { organizationId: ORG, customerAccountId: subject.id })));
    expect(err).toMatchObject({ statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT });
  });
});

describe('no hand-placed audit for the member Commands (Principle XIII gate 12, R-32)', () => {
  const backend = join(dirname(fileURLToPath(import.meta.url)), '..');

  function sources(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sources(path);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
    });
  }

  it('deletes role-service.ts', () => {
    expect(existsSync(join(backend, 'services', 'role-service.ts'))).toBe(false);
  });

  it('names the three actions in their Commands only, and the Commands record nothing by hand', () => {
    const actions = [
      'customer_account.change_role',
      'customer_account.remove_member',
      'customer_account.promote_organization_admin',
    ];
    for (const file of sources(backend)) {
      const text = readFileSync(file, 'utf8');
      const isCommand = file.endsWith('.command.ts');
      if (isCommand) expect(text, file).not.toContain('recordAuditFromContext');
      for (const action of actions) {
        if (text.includes(`'${action}'`)) expect(isCommand, `${file} names ${action}`).toBe(true);
      }
    }
  });
});
