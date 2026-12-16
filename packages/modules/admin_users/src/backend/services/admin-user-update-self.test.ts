/**
 * An administrator changing their own password proves they know the current
 * one, and a refused change leaves the account exactly as it was — its
 * sessions included. An accepted one revokes every session but the caller's,
 * before the new hash is written, and is audited as a password change.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminAuthenticationAttempt,
  AdminAuthenticationThrottlePort,
  AdminRolePort,
  AuthResolvedSession,
  AuthSessionPort,
  MfaLoginPort,
} from '@endora-commerce/contracts';
import type { Command, CommandBus, CommandContext } from '@endora-commerce/platform/commands';
import { hashPassword, verifyPassword } from '@endora-commerce/platform/kernel';
import { beforeAll, describe, expect, it } from 'vitest';
import { AdminUser } from '../entities/admin-user.entity.js';
import { AdminUserService, type AdminActorAuthority } from './admin-user-service.js';

const CURRENT = 'the-current-pass-123!';
const NEXT = 'a-new-strong-pass-456!';

let currentHash: string;

/** A throttle that admits every attempt and answers what the check found. */
const admitEverything: Pick<AdminAuthenticationThrottlePort, 'verify'> = {
  verify: async (_attempt, check) => (await check()).ok,
};

/** What `updateSelf` is told about the request, with the throttle out of the way. */
/** An actor whose reach covers every account, so the reach check is not what these cases test. */
const ACTOR: AdminActorAuthority = { permissions: ['*'] };

function ctx(extra: { sessionCookieValue?: string | undefined } = {}): {
  sessionCookieValue?: string | undefined;
  throttle: Pick<AdminAuthenticationThrottlePort, 'verify'>;
  origin: { ip?: string; knownDevice?: string };
} {
  return { throttle: admitEverything, origin: {}, ...extra };
}

interface AuditRecord {
  action: string;
  objectId: string;
  stateBefore: unknown;
  stateAfter: unknown;
}

interface Harness {
  service: AdminUserService;
  flushes: () => number;
  /** Every step in the order the service performed it. */
  steps: string[];
  audit: AuditRecord[];
}

/** The cookie values the stub session port resolves, and to what. */
const COOKIES: Record<string, { kind: string; adminUserId: string; id: string }> = {
  'own-cookie': { kind: 'admin', adminUserId: '00000000-0000-4000-8000-781000000005', id: 's-own' },
  'someone-elses-cookie': { kind: 'admin', adminUserId: 'a2', id: 's-other-admin' },
  'impersonation-cookie': { kind: 'impersonation', adminUserId: '00000000-0000-4000-8000-781000000005', id: 's-impersonation' },
};

function serviceOver(existing: AdminUser): Harness {
  let flushes = 0;
  const steps: string[] = [];
  const audit: AuditRecord[] = [];
  const em = {
    findOne: async () => existing,
    flush: async () => {
      flushes += 1;
      steps.push('flush');
    },
  } as unknown as EntityManager;
  const sessions = {
    loadSession: async (cookieValue: string) => {
      const found = COOKIES[cookieValue];
      if (!found) return null;
      return {
        kind: found.kind,
        session: { id: found.id, adminUserId: found.adminUserId },
      } as unknown as AuthResolvedSession;
    },
    destroyAllForAdmin: async (adminUserId: string, options?: { exceptSessionId?: string }) => {
      steps.push(`revoke:${adminUserId}:except=${options?.exceptSessionId ?? 'none'}`);
    },
  } as unknown as AuthSessionPort;
  // Records what the Command Bus would: one entry per Command, a child's included.
  const commandBus: Pick<CommandBus, 'run'> = {
    run: async function run<T>(command: Command<T>): Promise<T> {
      const ctx: CommandContext = {
        em,
        actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'admin' },
        run,
      };
      const outcome = await command.run(ctx);
      if (!outcome.skipAudit) {
        audit.push({
          action: command.action,
          objectId: command.objectId,
          stateBefore: outcome.before ?? null,
          stateAfter: outcome.after ?? null,
        });
      }
      return outcome.result;
    },
  };
  const mfa = {
    invalidatePending: async (subject: { subjectType: string; subjectId: string }) => {
      steps.push(`mfa:${subject.subjectType}:${subject.subjectId}`);
    },
  } as unknown as MfaLoginPort;
  return {
    service: new AdminUserService(
      () => em,
      {} as AdminRolePort,
      sessions,
      () => mfa,
      undefined,
      undefined,
      commandBus,
    ),
    flushes: () => flushes,
    steps,
    audit,
  };
}

function account(): AdminUser {
  return Object.assign(new AdminUser(), {
    id: '00000000-0000-4000-8000-781000000005',
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
    passwordHash: currentHash,
    status: 'active',
  });
}

describe('AdminUserService.updateSelf', () => {
  beforeAll(async () => {
    currentHash = await hashPassword(CURRENT);
  });

  it('edits the name without any password', async () => {
    const existing = account();
    const { service, flushes, steps, audit } = serviceOver(existing);
    await service.updateSelf('00000000-0000-4000-8000-781000000005', { firstName: 'Augusta' }, ctx({ sessionCookieValue: 'own-cookie' }));
    expect(existing.firstName).toBe('Augusta');
    expect(existing.passwordHash).toBe(currentHash);
    expect(flushes()).toBe(1);
    // A name is not a credential: no session is touched.
    expect(steps).toEqual(['flush']);
    expect(audit.map((entry) => entry.action)).toEqual(['admin_user.update']);
  });

  it.each([
    ['no current password', undefined],
    ['a wrong current password', 'not-the-current-password'],
    ['an empty current password', ''],
  ])('refuses a new password with %s and writes nothing', async (_label, currentPassword) => {
    const existing = account();
    const { service, flushes, steps, audit } = serviceOver(existing);
    await expect(
      service.updateSelf(
        '00000000-0000-4000-8000-781000000005',
        { firstName: 'Augusta', lastName: 'King', password: NEXT, currentPassword },
        ctx({ sessionCookieValue: 'own-cookie' }),
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'CURRENT_PASSWORD_INVALID' });
    // Nothing was revoked and nothing was audited.
    expect(steps).toEqual([]);
    expect(audit).toEqual([]);
    expect(existing).toMatchObject({
      firstName: 'Ada',
      lastName: 'Lovelace',
      passwordHash: currentHash,
    });
    expect(flushes()).toBe(0);
  });

  it('stores the new password, and the rest of the request, when the current one is right', async () => {
    const existing = account();
    const { service, flushes } = serviceOver(existing);
    await service.updateSelf(
      '00000000-0000-4000-8000-781000000005',
      { lastName: 'King', password: NEXT, currentPassword: CURRENT },
      ctx(),
    );
    expect(existing.lastName).toBe('King');
    expect(await verifyPassword(existing.passwordHash, NEXT)).toBe(true);
    expect(await verifyPassword(existing.passwordHash, CURRENT)).toBe(false);
    // The password change runs as the update's child: two Commands, each
    // flushing on the one transaction the bus opens.
    expect(flushes()).toBe(2);
  });

  it('ignores a current password sent without a new one', async () => {
    const existing = account();
    const { service } = serviceOver(existing);
    await service.updateSelf('00000000-0000-4000-8000-781000000005', { firstName: 'Augusta', currentPassword: 'anything' }, ctx());
    expect(existing.firstName).toBe('Augusta');
    expect(existing.passwordHash).toBe(currentHash);
  });

  it('withdraws every session but the caller\'s, and the pending logins, after the new hash is written', async () => {
    const existing = account();
    const { service, steps } = serviceOver(existing);
    await service.updateSelf(
      '00000000-0000-4000-8000-781000000005',
      { password: NEXT, currentPassword: CURRENT },
      ctx({ sessionCookieValue: 'own-cookie' }),
    );
    expect(steps).toEqual(['flush', 'revoke:00000000-0000-4000-8000-781000000005:except=s-own', 'mfa:admin:00000000-0000-4000-8000-781000000005']);
  });

  it.each([
    ['no cookie', undefined],
    ['a cookie that resolves to nothing', 'forged-cookie'],
    ['another administrator\'s session', 'someone-elses-cookie'],
    ['an impersonation session', 'impersonation-cookie'],
  ])('spares no session when the request carries %s', async (_label, sessionCookieValue) => {
    const existing = account();
    const { service, steps } = serviceOver(existing);
    await service.updateSelf(
      '00000000-0000-4000-8000-781000000005',
      { password: NEXT, currentPassword: CURRENT },
      ctx({ sessionCookieValue }),
    );
    expect(steps).toEqual(['flush', 'revoke:00000000-0000-4000-8000-781000000005:except=none', 'mfa:admin:00000000-0000-4000-8000-781000000005']);
  });

  it('reports a refusal from the revocation instead of a success', async () => {
    const existing = account();
    const refusing = {
      loadSession: async () => null,
      destroyAllForAdmin: async () => {
        throw new Error('auth is not here');
      },
    } as unknown as AuthSessionPort;
    const em = { findOne: async () => existing, flush: async () => {} } as unknown as EntityManager;
    const failing = new AdminUserService(() => em, {} as AdminRolePort, refusing);
    await expect(
      failing.updateSelf(
        '00000000-0000-4000-8000-781000000005',
        { lastName: 'King', password: NEXT, currentPassword: CURRENT },
        ctx(),
      ),
    ).rejects.toThrow('auth is not here');
  });

  it('changes the password without a second factor module to tell', async () => {
    const existing = account();
    const sessions = {
      loadSession: async () => null,
      destroyAllForAdmin: async () => {},
    } as unknown as AuthSessionPort;
    const em = { findOne: async () => existing, flush: async () => {} } as unknown as EntityManager;
    // `mfa` absent: the accessor answers nothing, and nothing is asked.
    const service = new AdminUserService(() => em, {} as AdminRolePort, sessions, () => undefined);
    await service.updateSelf('00000000-0000-4000-8000-781000000005', { password: NEXT, currentPassword: CURRENT }, ctx());
    expect(await verifyPassword(existing.passwordHash, NEXT)).toBe(true);
  });

  it('audits a password change as one, marked self-service, with no secret in it', async () => {
    const existing = account();
    const { service, audit } = serviceOver(existing);
    await service.updateSelf(
      '00000000-0000-4000-8000-781000000005',
      { password: NEXT, currentPassword: CURRENT },
      ctx({ sessionCookieValue: 'own-cookie' }),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'admin_user.change_password',
      objectId: '00000000-0000-4000-8000-781000000005',
      stateAfter: { via: 'self_service' },
    });
    const serialised = JSON.stringify(audit);
    expect(serialised).not.toContain(NEXT);
    expect(serialised).not.toContain(CURRENT);
    expect(serialised).not.toContain('$argon2');
  });

  it('audits a request that changes the name and the password as both', async () => {
    const existing = account();
    const { service, audit } = serviceOver(existing);
    await service.updateSelf(
      '00000000-0000-4000-8000-781000000005',
      { lastName: 'King', password: NEXT, currentPassword: CURRENT },
      ctx(),
    );
    expect(audit.map((entry) => entry.action)).toEqual([
      'admin_user.change_password',
      'admin_user.update',
    ]);
  });
});

describe('AdminUserService.updateSelf — a new password equal to the current one', () => {
  beforeAll(async () => {
    currentHash = await hashPassword(CURRENT);
  });

  it('is refused, and nothing is written, revoked or audited', async () => {
    const existing = account();
    const { service, flushes, steps, audit } = serviceOver(existing);
    await expect(
      service.updateSelf(
        '00000000-0000-4000-8000-781000000005',
        { lastName: 'King', password: CURRENT, currentPassword: CURRENT },
        ctx({ sessionCookieValue: 'own-cookie' }),
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: 'NEW_PASSWORD_UNCHANGED' });
    expect(existing).toMatchObject({ lastName: 'Lovelace', passwordHash: currentHash });
    expect(flushes()).toBe(0);
    expect(steps).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('is told apart from a wrong current password, which is checked first', async () => {
    // Both fields carry the same string, and it is not the current password:
    // the caller has proved nothing, so they are not told the two match.
    const existing = account();
    const { service } = serviceOver(existing);
    await expect(
      service.updateSelf('00000000-0000-4000-8000-781000000005', { password: NEXT, currentPassword: NEXT }, ctx()),
    ).rejects.toMatchObject({ statusCode: 403, code: 'CURRENT_PASSWORD_INVALID' });
  });
});

describe('AdminUserService.update — the generic edit sets no password', () => {
  beforeAll(async () => {
    currentHash = await hashPassword(CURRENT);
  });

  it('ignores a password handed to it past the type', async () => {
    const existing = account();
    const { service, steps } = serviceOver(existing);
    await service.update('00000000-0000-4000-8000-781000000005', {
      firstName: 'Augusta',
      password: NEXT,
    } as unknown as Parameters<AdminUserService['update']>[1], ACTOR);
    expect(existing.firstName).toBe('Augusta');
    expect(existing.passwordHash).toBe(currentHash);
    expect(steps).toEqual(['flush']);
  });
});

describe('AdminUserService — withdrawing an account', () => {
  beforeAll(async () => {
    currentHash = await hashPassword(CURRENT);
  });

  it('withdraws every session and pending login when the account is deactivated, after the write', async () => {
    const existing = account();
    const { service, steps } = serviceOver(existing);
    await service.update('00000000-0000-4000-8000-781000000005', { status: 'inactive' }, ACTOR);
    expect(existing.status).toBe('inactive');
    expect(steps).toEqual(['flush', 'revoke:00000000-0000-4000-8000-781000000005:except=none', 'mfa:admin:00000000-0000-4000-8000-781000000005']);
  });

  it('revokes nothing on an edit that leaves the account active', async () => {
    const existing = account();
    const { service, steps } = serviceOver(existing);
    await service.update('00000000-0000-4000-8000-781000000005', { firstName: 'Augusta', status: 'active' }, ACTOR);
    expect(steps).toEqual(['flush']);
  });

  it('withdraws every session and pending login when the account is deleted, after the write', async () => {
    const existing = account();
    const { service, steps } = serviceOver(existing);
    await service.softDelete('00000000-0000-4000-8000-781000000005', ACTOR);
    expect(existing.deletedAt).toBeInstanceOf(Date);
    expect(steps).toEqual(['flush', 'revoke:00000000-0000-4000-8000-781000000005:except=none', 'mfa:admin:00000000-0000-4000-8000-781000000005']);
  });
});

describe('AdminUserService.updateSelf — the current password is checked inside the throttle', () => {
  beforeAll(async () => {
    currentHash = await hashPassword(CURRENT);
  });

  it('takes the attempt under the key sign-in uses, with where the request came from', async () => {
    const existing = account();
    const { service } = serviceOver(existing);
    const attempts: AdminAuthenticationAttempt[] = [];
    const results: unknown[] = [];

    await expect(
      service.updateSelf(
        '00000000-0000-4000-8000-781000000005',
        { password: NEXT, currentPassword: 'not-the-current-password' },
        {
          throttle: {
            verify: async (attempt, check) => {
              attempts.push(attempt);
              const result = await check();
              results.push(result);
              return result.ok;
            },
          },
          origin: { ip: '203.0.113.9', knownDevice: 'v1.a1.device.stamp' },
        },
      ),
    ).rejects.toMatchObject({ code: 'CURRENT_PASSWORD_INVALID' });

    expect(attempts).toEqual([
      {
        factor: 'password',
        account: 'ada@example.com',
        ip: '203.0.113.9',
        knownDevice: 'v1.a1.device.stamp',
      },
    ]);
    expect(results).toEqual([{ ok: false, adminUserId: '00000000-0000-4000-8000-781000000005' }]);
  });

  it('passes the throttle refusal on and changes, revokes and audits nothing, even for the correct password', async () => {
    const existing = account();
    const { service, flushes, steps, audit } = serviceOver(existing);
    const refusal = new Error('throttled');

    await expect(
      service.updateSelf(
        '00000000-0000-4000-8000-781000000005',
        { firstName: 'Augusta', password: NEXT, currentPassword: CURRENT },
        {
          sessionCookieValue: 'own-cookie',
          throttle: {
            verify: async () => {
              throw refusal;
            },
          },
          origin: {},
        },
      ),
    ).rejects.toBe(refusal);

    expect(existing).toMatchObject({ firstName: 'Ada', passwordHash: currentHash });
    expect(flushes()).toBe(0);
    expect(steps).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('takes no attempt when no current password was presented at all', async () => {
    const existing = account();
    const { service } = serviceOver(existing);
    let taken = 0;

    await expect(
      service.updateSelf(
        '00000000-0000-4000-8000-781000000005',
        { password: NEXT },
        {
          throttle: {
            verify: async (_attempt, check) => {
              taken += 1;
              return (await check()).ok;
            },
          },
          origin: {},
        },
      ),
    ).rejects.toMatchObject({ code: 'CURRENT_PASSWORD_INVALID' });
    expect(taken).toBe(0);
  });
});
