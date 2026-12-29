import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AdminNotificationRecordPort, RecordAdminNotificationInput } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { READ_ONLY_ROLE_ID, TEST_RESTRICTED_ADMIN_ID } from '../../helpers/seed-admins.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminNotification, AdminRole } from '../../helpers/package-entities.js';

/**
 * Issue #2909 — a bell entry for the administrators who hold a permission.
 *
 * Who sees it is decided when the bell is read: the list, the unread count, one
 * entry's *mark as read* and *mark all as read* follow the reader's role as it
 * is now. The restricted admin of the seed holds `orders:read` alone.
 */
const RESTRICTED = { b2b_session: 'stub-restricted-admin-session' };
const SUPER = { b2b_session: 'stub-admin-session' };
const KIND = 'test.required_permission';
const CODE = 'returns:read';

interface Feed {
  items: Array<{ id: string; isRead: boolean }>;
  unreadCount: number;
}

describe('admin_notifications — an entry that requires a permission (#2909)', () => {
  let h: BackendServerHandle;
  let port: AdminNotificationRecordPort;

  const record = async (input: Partial<RecordAdminNotificationInput> = {}): Promise<string> =>
    (
      await port.record({
        audience: 'all_admins',
        requiredPermission: CODE,
        sourceModuleId: 'returns',
        kind: KIND,
        title: 'A refund is due',
        ...input,
      })
    ).id;
  const hold = (permissions: string[]) =>
    h.em().nativeUpdate(AdminRole, { id: READ_ONLY_ROLE_ID }, { permissions });
  const feed = async (cookies: Record<string, string>, query = ''): Promise<Feed> => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/notifications?limit=100${query}`, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Feed;
  };
  const sees = async (cookies: Record<string, string>, id: string): Promise<boolean> =>
    (await feed(cookies)).items.some((item) => item.id === id);
  const post = (path: string, cookies: Record<string, string>) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/notifications/${path}`, cookies });
  const clean = () => h.em().nativeDelete(AdminNotification, { kind: KIND }, { filters: false });

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<AdminNotificationRecordPort>('adminNotificationRecordPort');
  });
  beforeEach(async () => {
    await clean();
    await hold(['orders:read']);
  });
  afterAll(async () => {
    await clean();
    await hold(['orders:read']);
    await teardownBackendServer(h);
  });

  it('appears when the permission is given and goes when it is taken away', async () => {
    const id = await record();
    const before = (await feed(RESTRICTED)).unreadCount;
    expect(await sees(RESTRICTED, id)).toBe(false);

    await hold(['orders:read', CODE]);
    expect(await sees(RESTRICTED, id)).toBe(true);
    expect((await feed(RESTRICTED)).unreadCount).toBe(before + 1);
    expect((await feed(RESTRICTED, '&unread=true')).items.map((item) => item.id)).toContain(id);

    await hold(['orders:read']);
    expect(await sees(RESTRICTED, id)).toBe(false);
    expect((await feed(RESTRICTED)).unreadCount).toBe(before);
  });

  it('is marked read by its readers only, each for themselves', async () => {
    const id = await record();
    expect((await post(`${id}/read`, RESTRICTED)).statusCode).toBe(404);
    await post('mark-all-read', RESTRICTED);

    await hold([CODE]);
    expect((await feed(RESTRICTED)).items.find((item) => item.id === id)?.isRead, 'not marked while hidden').toBe(false);
    expect((await post(`${id}/read`, RESTRICTED)).statusCode).toBe(204);
    expect((await feed(RESTRICTED)).items.find((item) => item.id === id)?.isRead).toBe(true);
    expect((await feed(SUPER)).items.find((item) => item.id === id)?.isRead).toBe(false);

    const second = await record();
    expect((await post('mark-all-read', RESTRICTED)).json()).toEqual({ markedCount: 1 });
    expect((await feed(RESTRICTED)).items.find((item) => item.id === second)?.isRead).toBe(true);
    expect((await feed(RESTRICTED)).unreadCount).toBe(0);
  });

  it('reaches every permission through `*`, and is not opened by `admin:read`', async () => {
    const id = await record();
    expect(await sees(SUPER, id)).toBe(true);
    await hold(['admin:read']);
    expect(await sees(RESTRICTED, id)).toBe(false);
  });

  it('leaves the other entries as they were: `admin:read` for all, the target for a personal one', async () => {
    const all = await record({ requiredPermission: null, sourceModuleId: null });
    const own = await record({
      audience: 'admin_user',
      targetAdminUserId: TEST_RESTRICTED_ADMIN_ID,
      requiredPermission: null,
      sourceModuleId: null,
    });
    await hold([CODE]);
    expect([await sees(RESTRICTED, all), await sees(RESTRICTED, own)]).toEqual([false, true]);
    await hold(['admin:read']);
    expect([await sees(RESTRICTED, all), await sees(RESTRICTED, own)]).toEqual([true, true]);
  });

  it('is shown to nobody while the module that wrote it is off', async () => {
    const id = await record();
    await withModuleOff('returns', 'deactivated', async () => {
      expect(await sees(SUPER, id)).toBe(false);
    });
    expect(await sees(SUPER, id)).toBe(true);
  });

  it('refuses what could reach the wrong reader, or a module that is off', async () => {
    await expect(record({ sourceModuleId: null })).rejects.toThrow(/requiredPermission needs/);
    await expect(
      record({ audience: 'admin_user', targetAdminUserId: TEST_RESTRICTED_ADMIN_ID }),
    ).rejects.toThrow(/requiredPermission needs/);
    for (const bad of ['*', '', 'Returns:Read', 'a b', 'x'.repeat(129)]) {
      await expect(record({ requiredPermission: bad }), bad).rejects.toThrow(/permission code/);
    }
    expect(await h.em().count(AdminNotification, { kind: KIND }, { filters: false })).toBe(0);
  });

  it('answers the permission on the record, and is removed with the shared entries of its subject', async () => {
    const subjectId = '00000000-0000-4000-8000-00000000f909';
    const entry = await port.record({
      audience: 'all_admins',
      requiredPermission: CODE,
      sourceModuleId: 'returns',
      kind: KIND,
      title: 'A refund is due',
      subjectType: 'return_case',
      subjectId,
    });
    expect(entry).toMatchObject({ audience: 'all_admins', requiredPermission: CODE });
    const input = { subjectType: 'return_case', subjectId, sourceModuleId: 'returns' };
    expect(await port.removeBySubjectWithin(h.em(), input)).toBe(0);
    expect(await port.removeBySubjectWithin(h.em(), { ...input, includeBroadcasts: true })).toBe(1);
  });

  it('has a cap of its own: 51 of them archive one of theirs and no other entry', async () => {
    const all = await record({ requiredPermission: null, sourceModuleId: null });
    const other = await record({ requiredPermission: 'orders:read' });
    const first = await record();
    for (let i = 0; i < 50; i += 1) await record();
    const archived = await h.em().find(AdminNotification, { kind: KIND, archivedAt: { $ne: null } }, { filters: false });
    expect(archived.map((entry) => entry.id)).toEqual([first]);
    expect(await sees(SUPER, all)).toBe(true);
    expect(await sees(SUPER, other)).toBe(true);
  });
});
