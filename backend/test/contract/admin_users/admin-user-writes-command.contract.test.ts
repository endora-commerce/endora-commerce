import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_SESSION_COOKIE_NAME } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { PLATFORM_ADMIN_ROLE_ID, READ_ONLY_ROLE_ID } from '../../helpers/seed-admins.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — an administrator account's password writes and its deletion
 * run as Commands, end to end.
 *
 * Each entry is the Command Bus's: written on the account's own transaction,
 * naming whoever is in scope, and — because an administrator caused it —
 * carrying the request's IP address and user agent
 * (`specs/conventions/audit-state.md` §7). Before, these rows were written by
 * hand and left both columns empty.
 *
 * The command-line restore (`admin_users create` run again for an account
 * that exists) runs in the system scope the CLI dispatcher opens, so its entry
 * names no administrator and carries no network details.
 */

const USER_AGENT = 'admin-users-2474-contract';
const PASSWORD_A = 'first-strong-pass-2474!';
const PASSWORD_B = 'second-strong-pass-2474!';
const RUN = Date.now().toString(36);

describe('admin_users — account writes recorded by the Command Bus (#2474)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function createAccount(label: string, password: string, adminRoleId = READ_ONLY_ROLE_ID): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/admin-users',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: {
        email: `${label}-${RUN}@admin-users-2474.test`,
        password,
        firstName: 'Command',
        lastName: label,
        adminRoleId,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function entries(objectId: string, action: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { objectId, action }, { orderBy: { actedAt: 'asc', id: 'asc' } });
  }

  it('records a peer reset once, naming the operator, with the request network details', async () => {
    const id = await createAccount('reset', PASSWORD_A);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/admin-users/${id}/password`,
      cookies: { b2b_session: 'stub-admin-session' },
      headers: { 'user-agent': USER_AGENT },
      payload: { password: PASSWORD_B },
    });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await entries(id, 'admin_user.change_password');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.objectType).toBe('admin_user');
    expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expect(row.stateBefore ?? null).toBeNull();
    expect(row.stateAfter).toEqual({ email: `reset-${RUN}@admin-users-2474.test`, via: 'peer_reset' });
    expect(row.userAgent ?? null).toBe(USER_AGENT);
    expect(row.ipAddress ?? null).not.toBeNull();
    expect(row.requestId ?? null).not.toBeNull();
  });

  it('records a deletion once, naming the operator, with the request network details', async () => {
    const id = await createAccount('delete', PASSWORD_A);
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/admin-users/${id}`,
      cookies: { b2b_session: 'stub-admin-session' },
      headers: { 'user-agent': USER_AGENT },
    });
    expect(res.statusCode, res.body).toBeLessThan(300);

    const rows = await entries(id, 'admin_user.delete');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expect(row.stateBefore).toEqual({ email: `delete-${RUN}@admin-users-2474.test` });
    expect(row.stateAfter ?? null).toBeNull();
    expect(row.userAgent ?? null).toBe(USER_AGENT);
    expect(row.ipAddress ?? null).not.toBeNull();
  });

  it('records a self-service edit of the name and the password as both entries, naming the account', async () => {
    const id = await createAccount('self', PASSWORD_A, PLATFORM_ADMIN_ROLE_ID);
    const login = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/admin/login',
      payload: { email: `self-${RUN}@admin-users-2474.test`, password: PASSWORD_A },
    });
    expect(login.statusCode, login.body).toBe(200);
    const cookie = (login.cookies as Array<{ name: string; value: string }>).find(
      (c) => c.name === ADMIN_SESSION_COOKIE_NAME,
    )!.value;

    const res = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me',
      cookies: { [ADMIN_SESSION_COOKIE_NAME]: cookie },
      headers: { 'user-agent': USER_AGENT },
      payload: { lastName: 'Renamed', password: PASSWORD_B, currentPassword: PASSWORD_A },
    });
    expect(res.statusCode, res.body).toBe(200);

    const [password] = await entries(id, 'admin_user.change_password');
    const updates = await entries(id, 'admin_user.update');
    // The create entry is an `admin_user.create`; the one update is this request's.
    expect(updates).toHaveLength(1);
    const update = updates[0]!;
    expect(password).toBeDefined();
    for (const row of [password!, update]) {
      expect(row.actorAdminUserId).toBe(id);
      expect(row.userAgent ?? null).toBe(USER_AGENT);
      expect(row.ipAddress ?? null).not.toBeNull();
    }
    expect(password!.requestId).toBe(update.requestId);
    expect(password!.stateAfter).toEqual({ email: `self-${RUN}@admin-users-2474.test`, via: 'self_service' });
    // A platform-global record: the account's state before and after, never a secret.
    expect(update.stateBefore).toMatchObject({ email: `self-${RUN}@admin-users-2474.test`, status: 'active' });
    expect(update.stateAfter).toMatchObject({ email: `self-${RUN}@admin-users-2474.test`, status: 'active' });
    const dump = JSON.stringify([password, update]);
    expect(dump).not.toContain(PASSWORD_A);
    expect(dump).not.toContain(PASSWORD_B);
    expect(dump).not.toContain('$argon2');
  });

  // A regression guard: the command-line restore already named no administrator.
  it('records the command-line restore once, naming no administrator and no network details', async () => {
    const id = await createAccount('restore', PASSWORD_A);
    const cradle = h.container.cradle as unknown as {
      adminUserService: {
        restoreFromCli(
          id: string,
          input: { password: string; firstName: string; lastName: string; adminRoleId: string },
        ): Promise<unknown>;
      };
    };
    await withSystemScope('test: admin_users create, run again', () =>
      cradle.adminUserService.restoreFromCli(id, {
        password: PASSWORD_B,
        firstName: 'Command',
        lastName: 'Restored',
        adminRoleId: READ_ONLY_ROLE_ID,
      }),
    );

    const rows = await entries(id, 'admin_user.change_password');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.actorAdminUserId ?? null).toBeNull();
    expect(row.stateAfter).toEqual({ email: `restore-${RUN}@admin-users-2474.test`, via: 'cli' });
    expect(row.ipAddress ?? null).toBeNull();
    expect(row.userAgent ?? null).toBeNull();
  });
});
