import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminNotificationRecordPort } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_RESTRICTED_ADMIN_ID } from '../../helpers/seed-admins.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminNotification } from '../../helpers/package-entities.js';

/**
 * `sourceModuleId` on a bell entry (`specs/212-staff-announcements/contracts/bell-port.md`
 * §1–§2, research R-7).
 *
 * An entry that names the module that wrote it is shown, counted and bulk-marked
 * only while that module is effectively present (Principle XVII: a module that is
 * off behaves as if never installed — its bell entries included). Switching the
 * module back on restores them exactly as they were. An entry with no
 * `sourceModuleId` behaves as it always did.
 *
 * `tasks` stands for the writing module: it is present by default, and the
 * harness drives it off on the operator axis.
 */

const RESTRICTED = { b2b_session: 'stub-restricted-admin-session' };
const KIND = 'test.source_module_presence';

interface Feed {
  items: Array<{ id: string; isRead: boolean }>;
  unreadCount: number;
}

describe('admin_notifications — entries of a module that is off', () => {
  let h: BackendServerHandle;
  let port: AdminNotificationRecordPort;

  const feed = async (): Promise<Feed> => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/notifications?limit=100',
      cookies: RESTRICTED,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Feed;
  };

  const record = async (sourceModuleId: string | null) =>
    (
      await port.record({
        audience: 'admin_user',
        targetAdminUserId: TEST_RESTRICTED_ADMIN_ID,
        kind: KIND,
        title: 'An entry',
        sourceModuleId,
      })
    ).id;

  const clean = () =>
    h.em().nativeDelete(AdminNotification, { kind: KIND }, { filters: false });

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<AdminNotificationRecordPort>('adminNotificationRecordPort');
    await clean();
  });

  afterAll(async () => {
    await clean();
    await teardownBackendServer(h);
  });

  it('refuses a sourceModuleId that is not a module id', async () => {
    for (const bad of ['Tasks', 'tasks-module', '', 'x'.repeat(65), '1tasks']) {
      await expect(record(bad), bad).rejects.toThrow(/sourceModuleId/);
    }
    expect(await h.em().count(AdminNotification, { kind: KIND }, { filters: false })).toBe(0);
  });

  it('persists the sourceModuleId and answers it on the record', async () => {
    const answered = await port.record({
      audience: 'admin_user',
      targetAdminUserId: TEST_RESTRICTED_ADMIN_ID,
      kind: KIND,
      title: 'An entry',
      sourceModuleId: 'tasks',
    });
    expect(answered.sourceModuleId).toBe('tasks');
    const row = await h.em().findOneOrFail(AdminNotification, { id: answered.id }, { filters: false });
    expect(row.sourceModuleId).toBe('tasks');
    await clean();
  });

  it('leaves the entries of an absent module out of the cap: not counted, not archived', async () => {
    const CAP = 50;
    const live = { audience: 'admin_user', targetAdminUserId: TEST_RESTRICTED_ADMIN_ID, archivedAt: null } as const;
    // The recipient's live entries written by other tests count towards the cap too.
    const before = await h.em().find(AdminNotification, live, { filters: false, fields: ['id'] });
    const archivedNow = async (): Promise<number> =>
      h.em().fork().count(
        AdminNotification,
        { audience: 'admin_user', targetAdminUserId: TEST_RESTRICTED_ADMIN_ID, archivedAt: { $ne: null } },
        { filters: false },
      );
    const archivedBefore = await archivedNow();
    expect(before.length, 'room left under the cap for this test').toBeLessThan(CAP);

    try {
      // A visible entry older than the hidden one, so the hidden one is never the
      // oldest: ranking it would push this one past the cap even if a wrong fix
      // only spared the hidden row itself from archiving.
      await record(null);
      const hidden = await record('tasks');
      await withModuleOff('tasks', 'deactivated', async () => {
        // Exactly the cap of visible entries. Counting the hidden one would make 51
        // and archive the oldest of them.
        for (let i = before.length + 1; i < CAP; i += 1) await record(null);
        expect(await archivedNow(), 'the hidden entry is not counted').toBe(archivedBefore);

        await record(null);
        expect(await archivedNow(), 'one more visible entry: the cap archives one').toBe(archivedBefore + 1);
      });

      const row = await h.em().fork().findOneOrFail(AdminNotification, { id: hidden }, { filters: false });
      expect(row.archivedAt ?? null, 'the hidden entry is never archived').toBeNull();
      const restored = (await feed()).items.find((i) => i.id === hidden);
      expect(restored, 'listed again once the module is back').toBeDefined();
      expect(restored?.isRead).toBe(false);
    } finally {
      await clean();
      // Give back what the cap took from other tests' entries.
      if (before.length > 0) {
        await h.em().nativeUpdate(
          AdminNotification,
          { id: { $in: before.map((r) => r.id) } },
          { archivedAt: null },
          { filters: false },
        );
      }
    }
  });

  it('hides, refuses and leaves unread the entries of an absent module; restores them when it returns', async () => {
    const hidden = await record('tasks');
    const plain = await record(null);
    const before = await feed();
    expect(before.items.map((i) => i.id)).toEqual(expect.arrayContaining([hidden, plain]));
    const unreadBefore = before.unreadCount;

    await withModuleOff('tasks', 'deactivated', async () => {
      const off = await feed();
      const ids = off.items.map((i) => i.id);
      expect(ids).not.toContain(hidden);
      expect(ids).toContain(plain);
      expect(off.unreadCount).toBe(unreadBefore - 1);

      const read = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/notifications/${hidden}/read`,
        cookies: RESTRICTED,
      });
      expect(read.statusCode, read.body).toBe(404);

      const all = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/notifications/mark-all-read',
        cookies: RESTRICTED,
      });
      expect(all.statusCode, all.body).toBe(200);
      expect((await feed()).unreadCount).toBe(0);
    });

    const after = await feed();
    const restored = after.items.find((i) => i.id === hidden);
    expect(restored, 'listed again once the module is back').toBeDefined();
    expect(restored?.isRead).toBe(false);
    expect(after.items.find((i) => i.id === plain)?.isRead).toBe(true);
    expect(after.unreadCount).toBe(1);

    const read = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/notifications/${hidden}/read`,
      cookies: RESTRICTED,
    });
    expect(read.statusCode, read.body).toBe(204);
  });
});
