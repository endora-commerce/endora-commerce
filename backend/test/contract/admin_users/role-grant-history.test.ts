import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * A role write and a role assignment leave a history entry that says exactly
 * what was granted: the role's permission codes and two-factor flag before and
 * after, and the account's role before and after. Each one is a single entry,
 * attributed to the administrator who made it.
 */

const ROOT = { b2b_session: 'stub-admin-session' };

type State = Record<string, unknown> | null;

interface Entry {
  stateBefore: State;
  stateAfter: State;
  actorAdminUserId: string | null;
}

describe('role and role-assignment history entries record the full grant', () => {
  let h: BackendServerHandle;

  const entries = async (action: string, objectId: string): Promise<Entry[]> => {
    const rows = await h
      .em()
      .fork()
      .find(AuditLogEntry, { action, objectId }, { orderBy: { actedAt: 'asc' } });
    return rows.map((row) => ({
      stateBefore: (row.stateBefore ?? null) as State,
      stateAfter: (row.stateAfter ?? null) as State,
      actorAdminUserId: row.actorAdminUserId ?? null,
    }));
  };

  const putRole = async (code: string, permissions: string[]) => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/admin-roles/${code}`,
      cookies: ROOT,
      payload: { code, name: `Role ${code}`, permissions, requiresTwoFactor: false },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { id: string } }).data.id;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('records the permission codes and two-factor flag of a created and an updated role', async () => {
    const id = await putRole('history_desk', ['orders:read']);
    await putRole('history_desk', ['orders:read', 'orders:write']);

    const recorded = await entries('admin_role.upsert', id);
    expect(recorded).toHaveLength(2);
    // Two writes inside one clock tick share `actedAt`, so tell them apart by
    // what they record rather than by their order.
    const created = recorded.find((entry) => entry.stateBefore === null)!;
    const updated = recorded.find((entry) => entry.stateBefore !== null)!;

    expect(created.stateAfter).toMatchObject({
      code: 'history_desk',
      permissions: ['orders:read'],
      requiresTwoFactor: false,
    });
    expect(created.actorAdminUserId).toBe(TEST_ADMIN_ID);

    expect(updated.stateBefore).toMatchObject({
      code: 'history_desk',
      permissions: ['orders:read'],
      requiresTwoFactor: false,
    });
    expect(updated.stateAfter).toMatchObject({
      code: 'history_desk',
      permissions: ['orders:read', 'orders:write'],
      requiresTwoFactor: false,
    });
    expect(updated.actorAdminUserId).toBe(TEST_ADMIN_ID);
  });

  it('records what a deleted role granted', async () => {
    const id = await putRole('history_gone', ['orders:read']);
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/admin-roles/${id}`,
      cookies: ROOT,
    });
    expect(res.statusCode, res.body).toBe(204);

    const recorded = await entries('admin_role.delete', id);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.stateBefore).toMatchObject({
      code: 'history_gone',
      permissions: ['orders:read'],
      requiresTwoFactor: false,
    });
    expect(recorded[0]!.stateAfter).toBeNull();
  });

  it('records the role an account is created with and the role it is moved to', async () => {
    const firstRoleId = await putRole('history_first', ['orders:read']);
    const secondRoleId = await putRole('history_second', ['orders:read', 'orders:write']);

    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/admin-users',
      cookies: ROOT,
      payload: {
        email: 'role-history@example.com',
        password: 'a-role-history-password',
        firstName: 'Role',
        lastName: 'History',
        adminRoleId: firstRoleId,
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const userId = (created.json() as { data: { id: string } }).data.id;

    const moved = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/admin-users/${userId}`,
      cookies: ROOT,
      payload: { adminRoleId: secondRoleId },
    });
    expect(moved.statusCode, moved.body).toBe(200);

    const creations = await entries('admin_user.create', userId);
    expect(creations).toHaveLength(1);
    expect(creations[0]!.stateBefore).toBeNull();
    expect(creations[0]!.stateAfter).toMatchObject({ adminRoleId: firstRoleId, status: 'active' });
    expect(creations[0]!.actorAdminUserId).toBe(TEST_ADMIN_ID);

    const updates = await entries('admin_user.update', userId);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.stateBefore).toMatchObject({ adminRoleId: firstRoleId, status: 'active' });
    expect(updates[0]!.stateAfter).toMatchObject({ adminRoleId: secondRoleId, status: 'active' });
    expect(updates[0]!.actorAdminUserId).toBe(TEST_ADMIN_ID);
  });
});
