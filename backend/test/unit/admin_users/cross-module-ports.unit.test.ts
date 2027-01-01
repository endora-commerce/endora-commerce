import type { EntityManager } from '@mikro-orm/postgresql';
// This test constructs the service itself, over a stubbed `EntityManager`, and
// its stub compares the class it is handed by **identity**. So the entity has
// to be the copy the service under test holds — the package's own source, the
// same specifier the service is imported from below — and not the one off the
// published `entities` array, which is a second class with the same name
// (D-160.6.1). Nothing here composes the platform, so there is only one copy in
// this process and `check:singleton-identity`'s conjunct 1 is false.
import { AdminUser } from '../../../../packages/modules/admin_users/src/backend/entities/admin-user.entity.js';
import type {
  AdminAuthenticationThrottlePort,
  AdminRolePort,
  AdminRoleRecord,
  AuthSessionPort,
  CustomerAccountReadPort,
  CustomerAccountRecord,
} from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import type { AuditLogService } from '@endora-commerce/platform/composition';
import { hashPassword } from '@endora-commerce/platform/kernel';
import { AdminAuthService } from '../../../../packages/modules/admin_users/src/backend/services/admin-auth-service.js';
import { AdminUserService } from '../../../../packages/modules/admin_users/src/backend/services/admin-user-service.js';
import { ImpersonationService } from '../../../../packages/modules/admin_users/src/backend/services/impersonation-service.js';

/**
 * Feature 075, Phase C — `admin_users` states what it needs from `auth`,
 * `admin_roles` and `customer_accounts`.
 *
 * Twenty-two import sites, four answers, and the answers differ because the
 * questions do (FR-013):
 *
 *   - **sessions** are behaviour over a table `auth` owns, so they come over
 *     `AuthSessionPort` — an admin login that cannot mint a checkable session
 *     must refuse rather than issue one;
 *   - **roles** are `admin_roles`' rows, so "does this role exist?" is its
 *     question over `AdminRolePort` and not a second `em.findOne` against its
 *     table;
 *   - the **impersonation target** is `customer_accounts`' row, read through
 *     `CustomerAccountReadPort.findInOrganization`, which is the membership
 *     check and the identity read in one call;
 *   - **hashing** is a pure function over its argument and relocated to
 *     `src/kernel/crypto/`, because a gated port answering 503
 *     `MODULE_DISABLED` to "hash this string" would be a bug, not a degrade.
 *
 * The `EntityManager` below throws on any entity this module does not own, so
 * a read that goes around a port reads as "`admin_users` queried someone
 * else's table directly" rather than as a silent pass.
 */

function ownTablesOnly(admin: AdminUser | null): {
  em: () => EntityManager;
  flushes: () => number;
} {
  let flushes = 0;
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity !== AdminUser) {
        throw new Error(
          `admin_users queried an entity it does not own: ${String(
            (entity as { name?: string }).name ?? entity,
          )}`,
        );
      }
      if (admin === null) return null;
      if (where['email'] !== undefined && where['email'] !== admin.email) return null;
      if (where['id'] !== undefined && where['id'] !== admin.id) return null;
      return admin;
    },
    create: (entity: unknown, data: Record<string, unknown>) => {
      if (entity !== AdminUser) {
        throw new Error(
          `admin_users created an entity it does not own: ${String(
            (entity as { name?: string }).name ?? entity,
          )}`,
        );
      }
      return { id: 'a-new', ...data } as unknown as AdminUser;
    },
    persist: () => ({
      flush: async () => {
        flushes += 1;
      },
    }),
    flush: async () => {
      flushes += 1;
    },
    // Issue #470 — `impersonation.start` commits its audit entry (and, with a
    // reason, its own reason row) in one transaction on this module's em.
    transactional: async <T>(fn: (tx: unknown) => Promise<T>) => fn(em),
  } as unknown as EntityManager;
  return { em: () => em, flushes: () => flushes };
}

async function makeAdmin(password: string): Promise<AdminUser> {
  return {
    id: '00000000-0000-4000-8000-781000000101',
    email: 'operator@example.test',
    firstName: 'Ada',
    lastName: 'Operator',
    passwordHash: await hashPassword(password),
    adminRoleId: 'r-1',
    status: 'active',
    deletedAt: null,
    lastLoginAt: null,
  } as unknown as AdminUser;
}

/** A full-access actor: these tests are about which port is asked, not about reach. */
const FULL_ACCESS = { permissions: ['*'] };

const ROLE: AdminRoleRecord = {
  id: 'r-1',
  code: 'platform_admin',
  name: 'Platform Admin',
  permissions: ['*'],
  requiresTwoFactor: false,
  createdAt: new Date(),
  updatedAt: new Date(),
};

/** Only the five methods `AdminRolePort` publishes — never `admin_roles`' class. */
function rolePort(known: readonly AdminRoleRecord[]): {
  port: AdminRolePort;
  lookups: () => string[];
} {
  const lookups: string[] = [];
  const port: AdminRolePort = {
    list: async () => [...known],
    getById: async (id) => {
      lookups.push(id);
      const found = known.find((r) => r.id === id);
      // The same 404 the `em.findOne(AdminRole, …)` this replaced raised, now
      // raised by the module that owns the row.
      if (!found) throw new Error('Admin role not found.');
      return found;
    },
    findByCode: async (code) => known.find((r) => r.code === code) ?? null,
    upsertByCode: async () => ROLE,
    remove: async () => {},
  };
  return { port, lookups: () => lookups };
}

/** Spec 202 — an unrestricted administrator: the target lookup is what these cases measure. */
const UNRESTRICTED = { isRestricted: async () => false };
const SILENT = { warn: () => undefined };

function sessionPort(record: { cookieValue: string; expiresAt: Date }): {
  port: AuthSessionPort;
  created: () => string[];
} {
  const created: string[] = [];
  const port: AuthSessionPort = {
    createSession: async (input) => {
      created.push(input.kind);
      return {
        cookieValue: record.cookieValue,
        expiresAt: record.expiresAt,
        session: {
          id: 's-1',
          kind: input.kind,
          customerAccountId: input.customerAccountId ?? null,
          adminUserId: input.adminUserId ?? null,
          impersonatorAdminUserId: input.impersonatorAdminUserId ?? null,
          expiresAt: record.expiresAt,
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSeenAt: null,
          ipAddress: input.ipAddress ?? null,
          userAgent: input.userAgent ?? null,
        },
      };
    },
    loadSession: async () => null,
    destroySession: async () => {},
    destroyAllForCustomer: async () => {},
    destroyAllForAdmin: async () => {},
    touchLastSeen: async () => {},
    listRecentlyActiveCustomers: async () => [],
  };
  return { port, created: () => created };
}

const TARGET: CustomerAccountRecord = {
  id: '00000000-0000-4000-8000-781000000102',
  organizationId: '00000000-0000-4000-8000-781000000103',
  email: 'buyer@example.test',
  firstName: 'Bo',
  lastName: 'Buyer',
  organizationRoleId: '00000000-0000-4000-8000-0000000170b2',
  emailVerifiedAt: null,
  twoFactorEnabled: false,
  lastLoginAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  customFieldValues: {},
  deletedAt: null,
  customerGroupId: null,
  subtreeRollupEnabled: false,
  blockedAt: null,
  blockReason: null,
  blockSource: null,
  blockedByAdminUserId: null,
  blockedByCustomerAccountId: null,
  deletionRequestedByAdminUserId: null,
  anonymizedAt: null,
  preferredLanguage: null,
};

/** Only the methods this module calls, answered as `customer_accounts` would. */
function accountReadPort(): {
  port: CustomerAccountReadPort;
  scopedLookups: () => Array<{ id: string; organizationId: string }>;
} {
  const scopedLookups: Array<{ id: string; organizationId: string }> = [];
  const port = {
    findById: async (id: string) => (id === TARGET.id ? TARGET : null),
    findInOrganization: async (id: string, organizationId: string) => {
      scopedLookups.push({ id, organizationId });
      return id === TARGET.id && organizationId === TARGET.organizationId ? TARGET : null;
    },
  } as unknown as CustomerAccountReadPort;
  return { port, scopedLookups: () => scopedLookups };
}

/**
 * A session port that records only what a password write asks of it: which
 * admin's sessions were revoked, and — through `revokedBefore` — whether the
 * revocation happened before the row was flushed (issue #252).
 */
function revocationRecordingSessionPort(): {
  port: AuthSessionPort;
  revoked: () => string[];
} {
  const revoked: string[] = [];
  const port = {
    destroyAllForAdmin: async (adminUserId: string) => {
      revoked.push(adminUserId);
    },
  } as unknown as AuthSessionPort;
  return { port, revoked: () => revoked };
}

/**
 * A throttle that admits every attempt and answers what the check found. What
 * the real one does with repeated failures is asserted through the routes, in
 * `test/contract/admin_users/authentication-throttle.test.ts`.
 */
const admitEverything: AdminAuthenticationThrottlePort = {
  verify: async (_attempt, check) => (await check()).ok,
  issueKnownDevice: async () => null,
};

function recordingAuditLog(): { log: AuditLogService; actions: () => string[] } {
  const actions: string[] = [];
  const log = {
    record: async (input: { action: string }) => {
      actions.push(input.action);
    },
    recordWithin: (_em: unknown, input: { action: string }) => {
      actions.push(input.action);
    },
  } as unknown as AuditLogService;
  return { log, actions: () => actions };
}

describe('admin_users — sessions, roles and the impersonation target over ports', () => {
  it('mints the admin session through AuthSessionPort alone', async () => {
    const admin = await makeAdmin('a-very-strong-pass');
    const { em, flushes } = ownTablesOnly(admin);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const { port, created } = sessionPort({ cookieValue: 'cookie-value', expiresAt });

    const outcome = await new AdminAuthService(em, port, admitEverything).login({
      email: 'operator@example.test',
      password: 'a-very-strong-pass',
    });

    if (outcome.status !== 'authenticated') throw new Error('expected an authenticated login');
    expect(outcome.sessionCookieValue).toBe('cookie-value');
    expect(created()).toEqual(['admin']);
    // `lastLoginAt` is stamped and flushed on this module's own row.
    expect(admin.lastLoginAt).toBeInstanceOf(Date);
    expect(flushes()).toBe(1);
  });

  it('reads neither the account nor the password while the throttle refuses the attempt', async () => {
    // The attempt is taken first. Looking the account up, or comparing the
    // password, before asking the throttle would make a refused request do the
    // work — and take the time — of a verified one, for a known account only.
    const admin = await makeAdmin('a-very-strong-pass');
    const reads: unknown[] = [];
    const em = (() => ({
      findOne: async (_entity: unknown, where: unknown) => {
        reads.push(where);
        return admin;
      },
      flush: async () => undefined,
    })) as unknown as () => EntityManager;
    const { port, created } = sessionPort({ cookieValue: 'cookie-value', expiresAt: new Date() });
    const refusal = new Error('throttled');
    const attempts: unknown[] = [];
    const refusing: AdminAuthenticationThrottlePort = {
      verify: async (attempt) => {
        attempts.push(attempt);
        throw refusal;
      },
      issueKnownDevice: async () => null,
    };

    await expect(
      new AdminAuthService(em, port, refusing).login({
        email: 'Operator@Example.TEST',
        password: 'a-very-strong-pass',
        ip: '203.0.113.9',
        knownDevice: 'v1.a-1.device.stamp',
      }),
    ).rejects.toBe(refusal);

    expect(reads).toEqual([]);
    expect(created()).toEqual([]);
    // Keyed by the folded address, with the origin the route was given.
    expect(attempts).toEqual([
      {
        factor: 'password',
        account: 'operator@example.test',
        ip: '203.0.113.9',
        knownDevice: 'v1.a-1.device.stamp',
      },
    ]);
  });

  it('asks admin_roles whether a role exists instead of querying its table', async () => {
    const { em } = ownTablesOnly(null);
    const { port, lookups } = rolePort([ROLE]);

    const created = await new AdminUserService(em, port, revocationRecordingSessionPort().port).create({
      email: 'New.Operator@example.test',
      password: 'a-very-strong-pass',
      firstName: 'Nia',
      lastName: 'Operator',
      adminRoleId: 'r-1',
    }, FULL_ACCESS);

    expect(lookups()).toEqual(['r-1']);
    expect(created.email).toBe('new.operator@example.test');
  });

  it('refuses an unknown role without falling back to a local read', async () => {
    const { em } = ownTablesOnly(null);
    const { port } = rolePort([]);

    await expect(
      new AdminUserService(em, port, revocationRecordingSessionPort().port).create({
        email: 'new.operator@example.test',
        password: 'a-very-strong-pass',
        firstName: 'Nia',
        lastName: 'Operator',
        adminRoleId: 'r-missing',
      }, FULL_ACCESS),
    ).rejects.toThrow('Admin role not found.');
  });

  it('resolves the impersonation target through the organisation-scoped read', async () => {
    const admin = await makeAdmin('a-very-strong-pass');
    const { em } = ownTablesOnly(admin);
    const { port: sessions } = sessionPort({
      cookieValue: 'impersonation-cookie',
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const { port: accounts, scopedLookups } = accountReadPort();
    const { log, actions } = recordingAuditLog();

    const started = await new ImpersonationService(em, sessions, accounts, log, UNRESTRICTED, SILENT).start({
      adminUserId: '00000000-0000-4000-8000-781000000101',
      adminSessionCookieValue: 'admin-cookie',
      customerAccountId: '00000000-0000-4000-8000-781000000102',
      organizationId: '00000000-0000-4000-8000-781000000103',
    });

    expect(scopedLookups()).toEqual([{ id: '00000000-0000-4000-8000-781000000102', organizationId: '00000000-0000-4000-8000-781000000103' }]);
    expect(started.impersonatedCustomerAccount.email).toBe('buyer@example.test');
    expect(started.adminShadowSessionCookieValue).toBe('admin-cookie');
    // Audit before the cookie is minted (T179) survives the cut.
    expect(actions()).toEqual(['impersonation.start']);
  });

  it('refuses a target outside the organisation named in the route', async () => {
    const admin = await makeAdmin('a-very-strong-pass');
    const { em } = ownTablesOnly(admin);
    const { port: sessions } = sessionPort({
      cookieValue: 'impersonation-cookie',
      expiresAt: new Date(),
    });
    const { port: accounts } = accountReadPort();
    const { log, actions } = recordingAuditLog();

    await expect(
      new ImpersonationService(em, sessions, accounts, log, UNRESTRICTED, SILENT).start({
        adminUserId: '00000000-0000-4000-8000-781000000101',
        adminSessionCookieValue: 'admin-cookie',
        customerAccountId: '00000000-0000-4000-8000-781000000102',
        organizationId: 'org-2',
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'CUSTOMER_NOT_FOUND' });
    expect(actions()).toEqual([]);
  });
});
