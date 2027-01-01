import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StaffAnnouncementDetail } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminNotification, AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN, makeAdmin, makeRole, publish, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * US1 — publish to the right people (`specs/212-staff-announcements/spec.md`
 * US1 AS-1…AS-4, FR-003, FR-005, FR-016, A-3; research R-3, R-5; tasks.md
 * T030). Each recipient gets one personal, unread bell entry written in the
 * publish Command's transaction; nobody else gets anything.
 */

const API = '/api/v1/admin/staff-announcements';

interface BellItem {
  id: string;
  subjectType: string | null;
  subjectId: string | null;
  linkPath: string | null;
  titleMessage: { scope: string; key: string; params?: Record<string, unknown> } | null;
  isRead: boolean;
}

interface RecipientRow {
  admin_user_id: string | null;
  role_id_at_publication: string | null;
  role_name_at_publication: string | null;
  created_at: Date;
}

describe('staff_announcements — publish and delivery (US1)', () => {
  let h: BackendServerHandle;

  const bell = async (cookies: Record<string, string>): Promise<BellItem[]> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/notifications?limit=100', cookies });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { items: BellItem[] }).items;
  };

  const bellEntryOf = async (cookies: Record<string, string>, announcementId: string) =>
    (await bell(cookies)).filter((i) => i.subjectType === 'staff_announcement' && i.subjectId === announcementId);

  const recipients = async (announcementId: string): Promise<RecipientRow[]> =>
    h
      .em()
      .getConnection()
      .execute<RecipientRow[]>(
        `select admin_user_id, role_id_at_publication, role_name_at_publication, created_at
           from staff_announcement_recipients where announcement_id = ?`,
        [announcementId],
      );

  const recipientIds = async (announcementId: string): Promise<string[]> =>
    (await recipients(announcementId)).map((r) => r.admin_user_id as string).sort();

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('AS-1/AS-2: a member of the chosen role gets one unread bell entry; a member of another role gets none', async () => {
    const sales = await makeRole(h, ['admin:read']);
    const warehouse = await makeRole(h, ['admin:read']);
    const seller = await makeAdmin(h, { roleId: sales.id });
    const packer = await makeAdmin(h, { roleId: warehouse.id });

    const published = await publish(h, { title: 'Price list change', audience: [{ kind: 'role', refId: sales.id }] });
    expect(published.recipientCount).toBe(1);

    const entries = await bellEntryOf(seller.cookies, published.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      isRead: false,
      linkPath: `/my-announcements/${published.id}`,
      titleMessage: {
        scope: 'staff_announcements',
        key: 'notifications.published.title',
        params: { title: 'Price list change' },
      },
    });
    expect(await bellEntryOf(packer.cookies, published.id)).toEqual([]);

    const rows = await h
      .em()
      .find(AdminNotification, { subjectType: 'staff_announcement', subjectId: published.id }, { filters: false });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sourceModuleId: 'staff_announcements', targetAdminUserId: seller.adminUserId });
    expect(await recipientIds(published.id)).toEqual([seller.adminUserId]);
  });

  it('AS-3: everyone reaches active staff, those without a role and roles without admin:read (FR-005)', async () => {
    const bare = await makeRole(h, []);
    const noRole = await makeAdmin(h, { roleId: null });
    const bareMember = await makeAdmin(h, { roleId: bare.id });
    const inactive = await makeAdmin(h, { roleId: bare.id, status: 'inactive' });
    const deleted = await makeAdmin(h, { roleId: bare.id, deleted: true });

    const published = await publish(h, { audience: [{ kind: 'everyone' }] });
    const ids = await recipientIds(published.id);
    expect(ids).toEqual(expect.arrayContaining([noRole.adminUserId, bareMember.adminUserId]));
    expect(ids).not.toContain(inactive.adminUserId);
    expect(ids).not.toContain(deleted.adminUserId);
    expect(published.recipientCount).toBe(ids.length);

    expect(await bellEntryOf(noRole.cookies, published.id)).toHaveLength(1);
    expect(await bellEntryOf(bareMember.cookies, published.id)).toHaveLength(1);

    const rows = await recipients(published.id);
    expect(rows.find((r) => r.admin_user_id === noRole.adminUserId)).toMatchObject({
      role_id_at_publication: null,
      role_name_at_publication: null,
    });
    expect(rows.find((r) => r.admin_user_id === bareMember.adminUserId)).toMatchObject({
      role_id_at_publication: bare.id,
      role_name_at_publication: bare.name,
    });
  });

  it('AS-4: a draft writes no bell entry and no recipient', async () => {
    const role = await makeRole(h, []);
    const member = await makeAdmin(h, { roleId: role.id });
    const res = await h.app.inject({
      method: 'POST',
      url: API,
      cookies: ADMIN,
      payload: { title: 'Draft', body: 'Body', audience: [{ kind: 'role', refId: role.id }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const draft = res.json() as StaffAnnouncementDetail;
    expect(await bellEntryOf(member.cookies, draft.id)).toEqual([]);
    expect(await recipients(draft.id)).toEqual([]);
  });

  it('several roles are a union without duplicates; inactive and deleted accounts are never recipients', async () => {
    const a = await makeRole(h, []);
    const b = await makeRole(h, []);
    const inA = await makeAdmin(h, { roleId: a.id });
    const inB = await makeAdmin(h, { roleId: b.id });
    await makeAdmin(h, { roleId: a.id, status: 'inactive' });
    await makeAdmin(h, { roleId: b.id, deleted: true });

    const published = await publish(h, {
      audience: [
        { kind: 'role', refId: a.id },
        { kind: 'role', refId: b.id },
      ],
    });
    expect(await recipientIds(published.id)).toEqual([inA.adminUserId, inB.adminUserId].sort());
    expect(published.recipientCount).toBe(2);
    expect(await bellEntryOf(inA.cookies, published.id)).toHaveLength(1);
  });

  it('a publish that reaches nobody is allowed and answers recipientCount 0', async () => {
    const empty = await makeRole(h, []);
    const published = await publish(h, { audience: [{ kind: 'role', refId: empty.id }] });
    expect(published).toMatchObject({ status: 'published', recipientCount: 0 });
  });

  it('two concurrent publishes: one 200, one 409 STAFF_ANNOUNCEMENT_NOT_DRAFT, recipients written once', async () => {
    const role = await makeRole(h, []);
    const member = await makeAdmin(h, { roleId: role.id });
    const draft = (
      await h.app.inject({
        method: 'POST',
        url: API,
        cookies: ADMIN,
        payload: { title: 'Race', body: 'Body', audience: [{ kind: 'role', refId: role.id }] },
      })
    ).json() as StaffAnnouncementDetail;
    const go = () =>
      h.app.inject({
        method: 'POST',
        url: `${API}/${draft.id}/publish`,
        cookies: ADMIN,
        payload: { expectedVersion: draft.version },
      });
    const results = await Promise.all([go(), go()]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409]);
    const refused = results.find((r) => r.statusCode === 409);
    expect((refused?.json() as { error: { code: string } }).error.code).toBe('STAFF_ANNOUNCEMENT_NOT_DRAFT');
    expect(await recipientIds(draft.id)).toEqual([member.adminUserId]);
    expect(await bellEntryOf(member.cookies, draft.id)).toHaveLength(1);
  });

  it('a published announcement can no longer be edited (FR-016)', async () => {
    const role = await makeRole(h, []);
    const published = await publish(h, { title: 'Locked', audience: [{ kind: 'role', refId: role.id }] });
    for (const change of [
      { title: 'Changed' },
      { body: 'Changed' },
      { audience: [{ kind: 'everyone' }] },
      { requiresAcknowledgement: true },
    ]) {
      const res = await h.app.inject({
        method: 'PATCH',
        url: `${API}/${published.id}`,
        cookies: ADMIN,
        payload: { expectedVersion: published.version, ...change },
      });
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { error: { code: string } }).error.code).toBe('STAFF_ANNOUNCEMENT_NOT_DRAFT');
    }
    const after = (
      await h.app.inject({ method: 'GET', url: `${API}/${published.id}`, cookies: ADMIN })
    ).json() as StaffAnnouncementDetail;
    expect(after).toMatchObject({ title: 'Locked', requiresAcknowledgement: false, version: published.version });
  });

  it('the audience label snapshot survives the role being renamed and then deleted', async () => {
    const role = await makeRole(h, [], 'Night shift');
    await makeAdmin(h, { roleId: role.id });
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] });
    expect(published.audience).toEqual([{ kind: 'role', refId: role.id, labelSnapshot: 'Night shift' }]);

    await h.em().nativeUpdate(AdminRole, { id: role.id }, { name: 'Renamed shift' } as never);
    const renamed = (
      await h.app.inject({ method: 'GET', url: `${API}/${published.id}`, cookies: ADMIN })
    ).json() as StaffAnnouncementDetail;
    expect(renamed.audience).toEqual([{ kind: 'role', refId: role.id, labelSnapshot: 'Night shift' }]);

    await h.em().nativeUpdate(AdminUser, { adminRoleId: role.id }, { adminRoleId: null } as never);
    await h.em().nativeDelete(AdminRole, { id: role.id });
    const deleted = (
      await h.app.inject({ method: 'GET', url: `${API}/${published.id}`, cookies: ADMIN })
    ).json() as StaffAnnouncementDetail;
    expect(deleted.audience).toEqual([{ kind: 'role', refId: role.id, labelSnapshot: 'Night shift' }]);
    const rows = await recipients(published.id);
    expect(rows[0]?.role_name_at_publication).toBe('Night shift');
  });

  it('a 500-recipient publish writes every recipient and bell entry in one transaction', async () => {
    const role = await makeRole(h, []);
    const em = h.em();
    const ids: string[] = [];
    for (let i = 0; i < 500; i += 1) {
      const admin = em.create(AdminUser, {
        email: `sa-bulk-${role.id.slice(0, 8)}-${i}@example.test`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: 'Bulk',
        lastName: String(i),
        status: 'active',
      } as never);
      em.persist(admin);
      ids.push((admin as { id: string }).id);
    }
    await em.flush();

    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] });
    expect(published.recipientCount).toBe(500);
    const rows = await recipients(published.id);
    expect(rows).toHaveLength(500);
    expect(rows.map((r) => r.admin_user_id).sort()).toEqual([...ids].sort());
    // One write moment: every row carries the publication time.
    const publishedAt = new Date(published.publishedAt as string).getTime();
    expect(new Set(rows.map((r) => new Date(r.created_at).getTime()))).toEqual(new Set([publishedAt]));
    expect(
      await h
        .em()
        .count(AdminNotification, { subjectType: 'staff_announcement', subjectId: published.id }, { filters: false }),
    ).toBe(500);
  }, 60_000);

  it('A-3: who joins the role after publication is not a recipient; who leaves it stays one with the role at publication', async () => {
    const role = await makeRole(h, [], 'Day shift');
    const leaver = await makeAdmin(h, { roleId: role.id });
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] });

    const joiner = await makeAdmin(h, { roleId: role.id });
    await h.em().nativeUpdate(AdminUser, { id: leaver.adminUserId }, { adminRoleId: null } as never);

    expect(await bellEntryOf(joiner.cookies, published.id)).toEqual([]);
    expect(await recipientIds(published.id)).toEqual([leaver.adminUserId]);
    expect(await bellEntryOf(leaver.cookies, published.id)).toHaveLength(1);
    const rows = await recipients(published.id);
    expect(rows[0]).toMatchObject({ role_id_at_publication: role.id, role_name_at_publication: 'Day shift' });

    const open = (cookies: Record<string, string>) =>
      h.app.inject({ method: 'POST', url: `/api/v1/admin/my-announcements/${published.id}/open`, cookies, payload: {} });
    expect((await open(joiner.cookies)).statusCode).toBe(404);
    const opened = await open(leaver.cookies);
    expect(opened.statusCode, opened.body).toBe(200);
  });
});
