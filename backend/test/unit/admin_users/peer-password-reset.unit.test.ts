import type { EntityManager } from '@mikro-orm/postgresql';
// This test constructs the service itself, over a stubbed `EntityManager`, and
// its stub compares the class it is handed by **identity**. So the entity has
// to be the copy the service under test holds — the package's own source, the
// same specifier the service is imported from below — and not the one off the
// published `entities` array, which is a second class with the same name
// (D-160.6.1). Nothing here composes the platform, so there is only one copy in
// this process and `check:singleton-identity`'s conjunct 1 is false.
import { AdminUser } from '../../../../packages/modules/admin_users/src/backend/entities/admin-user.entity.js';
import type { AdminRolePort, AuthSessionPort } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import type { Command, CommandBus, CommandContext } from '@endora-commerce/platform/commands';
import { hashPassword, verifyPassword } from '@endora-commerce/platform/kernel';
import { AdminUserService } from '../../../../packages/modules/admin_users/src/backend/services/admin-user-service.js';

/**
 * Issue #252 — the peer password-reset seam, on its three claims:
 *
 *   1. the new hash is flushed **before** the target's sessions are revoked,
 *      so no session can be obtained with the old password after the
 *      revocation — revoking first left a sign-in between the two steps
 *      holding a session nothing would revoke;
 *   2. the write runs as a Command whose audit entry names the action and the
 *      route taken and carries neither the password nor its hash;
 *   3. nothing catches a refusal from `auth` — the reset reports the failure
 *      instead of a success it did not achieve.
 */

const OLD_PASSWORD = 'the-original-strong-pass';
const NEW_PASSWORD = 'the-replacement-strong-pass';
/** A full-access actor; the reach rule has its own tests beside the service. */
const FULL_ACCESS = { permissions: ['*'] };

interface AuditRecord {
  action: string;
  objectType: string;
  objectId: string;
  stateBefore: unknown;
  stateAfter: unknown;
}

async function makeAdmin(): Promise<AdminUser> {
  return {
    id: '00000000-0000-4000-8000-781000000105',
    email: 'operator@example.test',
    firstName: 'Ada',
    lastName: 'Operator',
    passwordHash: await hashPassword(OLD_PASSWORD),
    adminRoleId: 'r-1',
    status: 'active',
    deletedAt: null,
    lastLoginAt: null,
  } as unknown as AdminUser;
}

/** Records every step in the one order the caller performed them in. */
function tracingEm(
  admin: AdminUser | null,
  steps: string[],
): () => EntityManager {
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity !== AdminUser) throw new Error('unexpected entity');
      if (admin === null) return null;
      if (where['id'] !== undefined && where['id'] !== admin.id) return null;
      return admin;
    },
    flush: async () => {
      steps.push('flush');
    },
  } as unknown as EntityManager;
  return () => em;
}

/** Records what the Command Bus would: one entry per Command, on the stub's `em`. */
function recordingCommandBus(em: () => EntityManager, entries: AuditRecord[]): Pick<CommandBus, 'run'> {
  return {
    run: async function run<T>(command: Command<T>): Promise<T> {
      const ctx: CommandContext = {
        em: em(),
        actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'admin' },
        run,
      };
      const outcome = await command.run(ctx);
      if (!outcome.skipAudit) {
        entries.push({
          action: command.action,
          objectType: command.objectType,
          objectId: command.objectId,
          stateBefore: outcome.before ?? null,
          stateAfter: outcome.after ?? null,
        });
      }
      return outcome.result;
    },
  };
}

const rolePort = {} as unknown as AdminRolePort;

describe('admin_users — peer password reset', () => {
  it('flushes the new hash before revoking the target sessions', async () => {
    const admin = await makeAdmin();
    const steps: string[] = [];
    const entries: AuditRecord[] = [];
    const sessions = {
      destroyAllForAdmin: async (adminUserId: string) => {
        steps.push(`revoke:${adminUserId}`);
      },
    } as unknown as AuthSessionPort;

    const em = tracingEm(admin, steps);
    const service = new AdminUserService(
      em,
      rolePort,
      sessions,
      undefined,
      undefined,
      undefined,
      recordingCommandBus(em, entries),
    );

    const updated = await service.resetPassword('00000000-0000-4000-8000-781000000105', NEW_PASSWORD, FULL_ACCESS);

    expect(steps).toEqual(['flush', 'revoke:00000000-0000-4000-8000-781000000105']);
    expect(await verifyPassword(updated.passwordHash, NEW_PASSWORD)).toBe(true);
    expect(await verifyPassword(updated.passwordHash, OLD_PASSWORD)).toBe(false);
  });

  it('audits the change without recording the password or its hash', async () => {
    const admin = await makeAdmin();
    const steps: string[] = [];
    const entries: AuditRecord[] = [];
    const sessions = {
      destroyAllForAdmin: async () => {},
    } as unknown as AuthSessionPort;

    const em = tracingEm(admin, steps);
    const service = new AdminUserService(
      em,
      rolePort,
      sessions,
      undefined,
      undefined,
      undefined,
      recordingCommandBus(em, entries),
    );
    const updated = await service.resetPassword('00000000-0000-4000-8000-781000000105', NEW_PASSWORD, FULL_ACCESS);

    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.action).toBe('admin_user.change_password');
    expect(entry.objectType).toBe('admin_user');
    expect(entry.objectId).toBe('00000000-0000-4000-8000-781000000105');
    expect(entry.stateAfter).toMatchObject({ via: 'peer_reset' });

    const serialised = JSON.stringify(entry);
    expect(serialised).not.toContain(NEW_PASSWORD);
    expect(serialised).not.toContain(OLD_PASSWORD);
    expect(serialised).not.toContain(updated.passwordHash);
    expect(serialised).not.toContain('$argon2');
  });

  it('reports a refusal from the session seam instead of a success', async () => {
    const admin = await makeAdmin();
    const originalHash = admin.passwordHash;
    const steps: string[] = [];
    const entries: AuditRecord[] = [];
    const sessions = {
      destroyAllForAdmin: async () => {
        throw new Error('MODULE_DISABLED');
      },
    } as unknown as AuthSessionPort;

    const em = tracingEm(admin, steps);
    const service = new AdminUserService(
      em,
      rolePort,
      sessions,
      undefined,
      undefined,
      undefined,
      recordingCommandBus(em, entries),
    );

    await expect(service.resetPassword('00000000-0000-4000-8000-781000000105', NEW_PASSWORD, FULL_ACCESS)).rejects.toThrow('MODULE_DISABLED');
    // The new password is in force by then: the write precedes the revocation
    // on purpose, and the caller is told the reset did not complete.
    expect(admin.passwordHash).not.toBe(originalHash);
    expect(steps).toEqual(['flush']);
    expect(entries).toHaveLength(1);
  });

  it('404s on an admin user that is not there', async () => {
    const steps: string[] = [];
    const sessions = {
      destroyAllForAdmin: async () => {
        steps.push('revoke');
      },
    } as unknown as AuthSessionPort;

    const em = tracingEm(null, steps);
    const service = new AdminUserService(
      em,
      rolePort,
      sessions,
      undefined,
      undefined,
      undefined,
      recordingCommandBus(em, []),
    );

    await expect(service.resetPassword('a-missing', NEW_PASSWORD, FULL_ACCESS)).rejects.toThrow(
      'Admin user not found.',
    );
    expect(steps).toEqual([]);
  });
});
