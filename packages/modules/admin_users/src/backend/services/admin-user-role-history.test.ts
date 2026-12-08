/**
 * Creating an account and moving it to another role each run as one Command,
 * and the history entry carries the account's role before and after, so the
 * history shows which role was handed out.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminRolePort, AdminRoleRecord, AuthSessionPort } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { describe, expect, it } from 'vitest';
import { AdminUser } from '../entities/admin-user.entity.js';
import { AdminUserService } from './admin-user-service.js';

const ROLES: Record<string, string[]> = {
  'role-orders': ['orders:read', 'orders:write'],
  'role-reader': ['orders:read'],
};

const FULL_ACCESS = { permissions: ['*'] };
const USER_ID = '00000000-0000-4000-8000-781000000007';

interface Recorded {
  action: string;
  objectType: string;
  objectId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

function recordingBus(em: EntityManager, recorded: Recorded[]): Pick<CommandBus, 'run'> {
  return {
    run: async <T>(command: Command<T>): Promise<T> => {
      const ctx = {
        em,
        actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'admin' as const },
      };
      const captured = command.capture ? await command.capture(ctx) : null;
      const outcome = await command.run(ctx);
      if (!outcome.skipAudit) {
        recorded.push({
          action: command.action,
          objectType: command.objectType,
          objectId: command.objectId,
          before: (outcome.before !== undefined ? outcome.before : captured) ?? null,
          after: outcome.after ?? null,
        });
      }
      return outcome.result;
    },
  };
}

function serviceOver(existing?: AdminUser): { service: AdminUserService; recorded: Recorded[] } {
  const em = {
    findOne: async () => existing ?? null,
    create: (_entity: unknown, data: Partial<AdminUser>) => Object.assign(new AdminUser(), data),
    persist: () => ({ flush: async () => undefined }),
    flush: async () => undefined,
  } as unknown as EntityManager;
  const roles = {
    getById: async (id: string) =>
      ({ id, code: id, name: id, permissions: ROLES[id] ?? [], requiresTwoFactor: false }) as unknown as AdminRoleRecord,
  } as unknown as AdminRolePort;
  const sessions = { destroyAllForAdmin: async () => undefined } as unknown as AuthSessionPort;
  const recorded: Recorded[] = [];
  const service = new AdminUserService(
    () => em,
    roles,
    sessions,
    undefined,
    undefined,
    undefined,
    undefined,
    recordingBus(em, recorded),
  );
  return { service, recorded };
}

describe('AdminUserService — role-assignment history entries', () => {
  it('records the role an account is created with', async () => {
    const { service, recorded } = serviceOver();

    const user = await service.create(
      {
        email: 'new@example.com',
        password: 'a-password-they-remember',
        firstName: 'Ada',
        lastName: 'Lovelace',
        adminRoleId: 'role-orders',
      },
      FULL_ACCESS,
    );

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      action: 'admin_user.create',
      objectType: 'admin_user',
      objectId: user.id,
      before: null,
      after: { adminRoleId: 'role-orders', status: 'active' },
    });
  });

  it('records the role before and after a move to another role', async () => {
    const existing = Object.assign(new AdminUser(), {
      id: USER_ID,
      email: 'held@example.com',
      passwordHash: 'unchanged',
      firstName: 'Held',
      lastName: 'Account',
      adminRoleId: 'role-reader',
      status: 'active',
      deletedAt: null,
    });
    const { service, recorded } = serviceOver(existing);

    await service.update(USER_ID, { adminRoleId: 'role-orders' }, FULL_ACCESS);

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      action: 'admin_user.update',
      objectType: 'admin_user',
      objectId: USER_ID,
      before: { adminRoleId: 'role-reader', status: 'active' },
      after: { adminRoleId: 'role-orders', status: 'active' },
    });
  });
});
