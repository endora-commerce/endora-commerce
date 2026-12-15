/**
 * Issue #2474 — an administrator account's password writes and its deletion
 * are Commands (Constitution XIII).
 *
 * A peer reset, a deletion, a self-service edit and the `admin_users create`
 * re-run for an existing account run through the **real** `CommandBus` here,
 * with a recording audit port and an in-memory EntityManager. The bus writes
 * each entry, naming whoever is in scope, on the transaction the account is
 * written on, with the request's IP address and user agent when an
 * administrator caused it (`specs/conventions/audit-state.md` §7). The service
 * writes none by hand.
 *
 * An `AdminUser` is a platform-global record (`audit-state.md` §5), so its
 * entries may carry values — but never the password or its hash.
 */
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type {
  AdminAuthenticationThrottlePort,
  AdminRolePort,
  AuthSessionPort,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { hashPassword, type RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { AdminUser } from '../entities/admin-user.entity.js';
import { AdminUserService } from './admin-user-service.js';

const OPERATOR = randomUUID();
const ACCOUNT = randomUUID();
const ROLE = randomUUID();
const CURRENT = 'the-current-pass-2474!';
const NEXT = 'the-next-pass-2474!';
/** What the request scope hands the bus for an HTTP request. */
type CommandRequestMeta = { ipAddress: string | null; userAgent: string | null; requestId: string | null };

const META: CommandRequestMeta = { ipAddress: '203.0.113.74', userAgent: 'admin-users-2474', requestId: 'req-2474' };

const throttle: Pick<AdminAuthenticationThrottlePort, 'verify'> = {
  verify: async (_attempt, check) => (await check()).ok,
};

type Where = Record<string, unknown>;

function matches(row: AdminUser, where: Where): boolean {
  return Object.entries(where).every(([key, value]) => {
    const actual = (row as unknown as Record<string, unknown>)[key];
    return value === null ? actual == null : actual === value;
  });
}

/**
 * Two views of one table: the Command's transactional `em` (what the bus
 * forks) and the service's own `emFactory()`. A flush through the second is a
 * write made outside the Command's transaction, and is counted.
 */
function harness(options: { meta?: CommandRequestMeta | undefined } = {}) {
  const rows: AdminUser[] = [];
  const steps: string[] = [];
  const findOne = async (_entity: unknown, where: Where) => rows.find((row) => matches(row, where)) ?? null;
  const tx = {
    findOne,
    flush: async () => {
      steps.push('flush:tx');
    },
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => {
      const result = await fn(tx);
      steps.push('commit');
      return result;
    },
  };
  const outside = {
    findOne,
    flush: async () => {
      steps.push('flush:outside');
    },
  };
  const entries: RecordAuditInput[] = [];
  const handWritten: unknown[] = [];
  const bus = new CommandBus(
    { em: tx } as never,
    {
      recordWithin: (_em: unknown, input: RecordAuditInput) => {
        entries.push(structuredClone(input));
        return input as never;
      },
    } as never,
    new EventBus(),
    { getRequestMeta: () => options.meta },
  );
  const sessions = {
    loadSession: async () => null,
    destroyAllForAdmin: async (adminUserId: string) => {
      steps.push(`revoke:${adminUserId}`);
    },
  } as unknown as AuthSessionPort;
  const roles = { getById: async () => ({ id: ROLE, code: 'r', permissions: ['*'] }) } as unknown as AdminRolePort;
  // The slot the hand-written recorder took: a row written there is counted.
  const handWrittenPort = {
    recordWithin: (_em: unknown, input: unknown) => {
      handWritten.push(structuredClone(input));
    },
    record: async (input: unknown) => {
      handWritten.push(structuredClone(input));
    },
  };
  const service = new AdminUserService(
    () => outside as unknown as EntityManager,
    roles,
    sessions,
    handWrittenPort as never,
    undefined,
    undefined,
    undefined,
    { run: bus.run.bind(bus) },
  );
  return { rows, steps, entries, handWritten, service };
}

async function account(overrides: Partial<AdminUser> = {}): Promise<AdminUser> {
  return Object.assign(new AdminUser(), {
    id: ACCOUNT,
    email: 'ada-2474@example.test',
    firstName: 'Ada',
    lastName: 'Lovelace',
    passwordHash: await hashPassword(CURRENT),
    adminRoleId: ROLE,
    status: 'active',
    deletedAt: null,
    avatarAssetId: null,
    bio: null,
    ...overrides,
  });
}

const asOperator = <T>(fn: () => Promise<T>) => withSystemScopeActingFor(OPERATOR, 'test: an operator acts', fn);
const asTheAccount = <T>(fn: () => Promise<T>) => withSystemScopeActingFor(ACCOUNT, 'test: the account acts', fn);

/** What an entry must never carry, at any depth. */
function expectNoSecret(entries: unknown[], hash: string): void {
  const dump = JSON.stringify(entries);
  expect(dump).not.toContain(CURRENT);
  expect(dump).not.toContain(NEXT);
  expect(dump).not.toContain(hash);
  expect(dump).not.toContain('$argon2');
}

describe('AdminUserService — password writes and deletion as Commands (#2474)', () => {
  it('runs a peer reset as one admin_user.change_password Command naming the operator', async () => {
    const h = harness({ meta: META });
    const row = await account();
    h.rows.push(row);

    await asOperator(() => h.service.resetPassword(ACCOUNT, NEXT, { permissions: ['*'] }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'admin_user.change_password',
      objectType: 'admin_user',
      objectId: ACCOUNT,
      actorAdminUserId: OPERATOR,
      stateBefore: null,
      stateAfter: { email: 'ada-2474@example.test', via: 'peer_reset' },
      ipAddress: META.ipAddress,
      userAgent: META.userAgent,
      requestId: META.requestId,
    });
    // The hash is written in the Command's transaction; the sessions go after it commits.
    expect(h.steps).toEqual(['flush:tx', 'commit', `revoke:${ACCOUNT}`]);
    expectNoSecret(h.entries, row.passwordHash);
  });

  it('runs a deletion as one admin_user.delete Command naming the operator', async () => {
    const h = harness({ meta: META });
    h.rows.push(await account());

    await asOperator(() => h.service.softDelete(ACCOUNT, { permissions: ['*'] }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'admin_user.delete',
      objectType: 'admin_user',
      objectId: ACCOUNT,
      actorAdminUserId: OPERATOR,
      stateBefore: { email: 'ada-2474@example.test' },
      stateAfter: null,
      ipAddress: META.ipAddress,
      userAgent: META.userAgent,
    });
    expect(h.rows[0]!.deletedAt).toBeInstanceOf(Date);
    expect(h.rows[0]!.status).toBe('inactive');
    expect(h.steps).toEqual(['flush:tx', 'commit', `revoke:${ACCOUNT}`]);
  });

  it('runs a self-service name edit as one admin_user.update Command naming the account itself', async () => {
    const h = harness({ meta: META });
    h.rows.push(await account());

    await asTheAccount(() =>
      h.service.updateSelf(ACCOUNT, { lastName: 'King' }, { throttle, origin: {} }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    const state = { email: 'ada-2474@example.test', status: 'active', adminRoleId: ROLE, avatarAssetId: null, bio: null };
    expect(h.entries[0]).toMatchObject({
      action: 'admin_user.update',
      objectType: 'admin_user',
      objectId: ACCOUNT,
      actorAdminUserId: ACCOUNT,
      stateBefore: state,
      stateAfter: state,
      ipAddress: META.ipAddress,
      userAgent: META.userAgent,
    });
    expect(h.rows[0]!.lastName).toBe('King');
    expect(h.steps).toEqual(['flush:tx', 'commit']);
  });

  it('runs a self-service password change as one admin_user.change_password Command', async () => {
    const h = harness({ meta: META });
    const row = await account();
    h.rows.push(row);

    await asTheAccount(() =>
      h.service.updateSelf(ACCOUNT, { password: NEXT, currentPassword: CURRENT }, { throttle, origin: {} }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'admin_user.change_password',
      objectId: ACCOUNT,
      actorAdminUserId: ACCOUNT,
      stateBefore: null,
      stateAfter: { email: 'ada-2474@example.test', via: 'self_service' },
      ipAddress: META.ipAddress,
      userAgent: META.userAgent,
    });
    expect(h.steps).toEqual(['flush:tx', 'commit', `revoke:${ACCOUNT}`]);
    expectNoSecret(h.entries, row.passwordHash);
  });

  it('records a request that changes the name and the password as both, in one transaction', async () => {
    const h = harness({ meta: META });
    const row = await account();
    h.rows.push(row);

    await asTheAccount(() =>
      h.service.updateSelf(
        ACCOUNT,
        { lastName: 'King', password: NEXT, currentPassword: CURRENT },
        { throttle, origin: {} },
      ),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries.map((entry) => entry.action)).toEqual(['admin_user.change_password', 'admin_user.update']);
    for (const entry of h.entries) {
      expect(entry).toMatchObject({ objectId: ACCOUNT, actorAdminUserId: ACCOUNT, userAgent: META.userAgent });
    }
    expect(h.steps.filter((step) => step === 'commit')).toHaveLength(1);
    expect(h.steps.at(-1)).toBe(`revoke:${ACCOUNT}`);
    expect(h.rows[0]!.lastName).toBe('King');
    expectNoSecret(h.entries, row.passwordHash);
  });

  it('runs the command-line restore as one admin_user.change_password Command with no acting administrator', async () => {
    const h = harness();
    const row = await account({ status: 'inactive', deletedAt: new Date('2026-12-01T00:00:00Z') });
    h.rows.push(row);

    await withSystemScope('test: admin_users create, run again', () =>
      h.service.restoreFromCli(ACCOUNT, { password: NEXT, firstName: 'Ada', lastName: 'King', adminRoleId: ROLE }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'admin_user.change_password',
      objectType: 'admin_user',
      objectId: ACCOUNT,
      actorAdminUserId: null,
      stateBefore: null,
      stateAfter: { email: 'ada-2474@example.test', via: 'cli' },
      ipAddress: null,
      userAgent: null,
    });
    expect(h.rows[0]).toMatchObject({ status: 'active', deletedAt: null, lastName: 'King' });
    expect(h.steps).toEqual(['flush:tx', 'commit', `revoke:${ACCOUNT}`]);
    expectNoSecret(h.entries, row.passwordHash);
  });
});
