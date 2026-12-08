/**
 * Every role write runs as one Command, and its history entry carries the
 * whole grant — the permission codes and the two-factor flag — before and
 * after, so the history shows exactly which codes and flags changed.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminUserReadPort } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { describe, expect, it } from 'vitest';
import { AdminRoleService } from './admin-role-service.js';
import type { PermissionCatalogueService } from './permission-catalogue.service.js';

const KNOWN = ['orders:read', 'orders:write', 'catalog:read'];

interface StoredRole {
  id: string;
  code: string;
  name: string;
  permissions: string[];
  requiresTwoFactor: boolean;
}

interface Recorded {
  action: string;
  objectType: string;
  objectId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

const ROLE_ID = '00000000-0000-4000-8000-0000000a7e02';

/** A bus that runs each Command on the fake EntityManager and keeps what it would record. */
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

function serviceOver(existing: StoredRole | null): {
  service: AdminRoleService;
  recorded: Recorded[];
} {
  let row = existing;
  const em = {
    findOne: async () => row,
    create: (_entity: unknown, data: Omit<StoredRole, 'id'> & { id?: string }) => {
      row = { id: data.id ?? ROLE_ID, ...data } as StoredRole;
      return row;
    },
    persist: () => ({ flush: async () => undefined }),
    remove: () => {
      row = null;
      return { flush: async () => undefined };
    },
    flush: async () => undefined,
  } as unknown as EntityManager;
  const recorded: Recorded[] = [];
  const service = new AdminRoleService(
    () => em,
    { listKnownCodes: () => KNOWN } as unknown as PermissionCatalogueService,
    { listByRoleId: async () => [] } as unknown as AdminUserReadPort,
    recordingBus(em, recorded),
  );
  return { service, recorded };
}

describe('AdminRoleService — history entries', () => {
  it('records the full grant of a created role', async () => {
    const { service, recorded } = serviceOver(null);

    const role = await service.upsertByCode({
      code: 'order_desk',
      name: 'Order desk',
      permissions: ['orders:read'],
      requiresTwoFactor: true,
    });

    expect(recorded).toEqual([
      {
        action: 'admin_role.upsert',
        objectType: 'admin_role',
        objectId: role.id,
        before: null,
        after: {
          code: 'order_desk',
          name: 'Order desk',
          permissions: ['orders:read'],
          requiresTwoFactor: true,
        },
      },
    ]);
  });

  it('records the grant before and after an update', async () => {
    const { service, recorded } = serviceOver({
      id: ROLE_ID,
      code: 'order_desk',
      name: 'Order desk',
      permissions: ['orders:read'],
      requiresTwoFactor: false,
    });

    await service.upsertByCode({
      code: 'order_desk',
      name: 'Order desk',
      permissions: ['orders:read', 'orders:write'],
      requiresTwoFactor: true,
    });

    expect(recorded).toEqual([
      {
        action: 'admin_role.upsert',
        objectType: 'admin_role',
        objectId: ROLE_ID,
        before: {
          code: 'order_desk',
          name: 'Order desk',
          permissions: ['orders:read'],
          requiresTwoFactor: false,
        },
        after: {
          code: 'order_desk',
          name: 'Order desk',
          permissions: ['orders:read', 'orders:write'],
          requiresTwoFactor: true,
        },
      },
    ]);
  });

  it('records what a deleted role granted', async () => {
    const { service, recorded } = serviceOver({
      id: ROLE_ID,
      code: 'order_desk',
      name: 'Order desk',
      permissions: ['orders:read'],
      requiresTwoFactor: true,
    });

    await service.remove(ROLE_ID);

    expect(recorded).toEqual([
      {
        action: 'admin_role.delete',
        objectType: 'admin_role',
        objectId: ROLE_ID,
        before: {
          code: 'order_desk',
          name: 'Order desk',
          permissions: ['orders:read'],
          requiresTwoFactor: true,
        },
        after: null,
      },
    ]);
  });

  it('records nothing for a refused write', async () => {
    const { service, recorded } = serviceOver(null);

    await expect(
      service.upsertByCode(
        { code: 'order_desk', name: 'Order desk', permissions: ['catalog:read'] },
        { grantor: { permissions: ['orders:read'] } },
      ),
    ).rejects.toMatchObject({ code: 'ADMIN_ROLE_GRANT_EXCEEDED' });

    expect(recorded).toEqual([]);
  });
});
