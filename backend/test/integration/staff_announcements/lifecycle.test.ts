import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  MyStaffAnnouncementsListResponse,
  StaffAnnouncementDetail,
  StaffAnnouncementListResponse,
  StaffAnnouncementReportResponse,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ADMIN, makeAdmin, makeRole, publish, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * US6 — the announcement lifecycle (`specs/212-staff-announcements/spec.md` US6
 * AS-1…AS-4, FR-016–FR-018; tasks.md T049): a draft delivers nothing and can be
 * deleted; a published announcement can be withdrawn — it vanishes from every
 * recipient's bell and list without a new notification, and its report stays
 * viewable, marked withdrawn and frozen.
 */

const API = '/api/v1/admin/staff-announcements';
const MINE = '/api/v1/admin/my-announcements';

interface BellItem {
  subjectType: string | null;
  subjectId: string | null;
}

describe('staff_announcements — lifecycle (US6)', () => {
  let h: BackendServerHandle;

  const call = (
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
    cookies: Record<string, string> = ADMIN,
  ) => h.app.inject({ method, url, cookies, ...(payload === undefined ? {} : { payload }) });
  const codeOf = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;

  const bellOf = async (cookies: Record<string, string>): Promise<BellItem[]> => {
    const res = await call('GET', '/api/v1/admin/notifications?limit=100', undefined, cookies);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { items: BellItem[] }).items;
  };
  const announcementEntries = async (id: string): Promise<number> => {
    const rows = await h
      .em()
      .getConnection()
      .execute<Array<{ n: string }>>(
        `select count(*) as n from admin_notifications where subject_type = 'staff_announcement' and subject_id = ?`,
        [id],
      );
    return Number(rows[0]?.n);
  };
  const mine = async (cookies: Record<string, string>): Promise<MyStaffAnnouncementsListResponse> => {
    const res = await call('GET', MINE, undefined, cookies);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as MyStaffAnnouncementsListResponse;
  };
  const report = async (id: string): Promise<StaffAnnouncementReportResponse> => {
    const res = await call('GET', `${API}/${id}/report`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as StaffAnnouncementReportResponse;
  };
  const listItem = async (id: string, query = '?limit=100') => {
    const res = await call('GET', `${API}${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as StaffAnnouncementListResponse).items.find((item) => item.id === id);
  };
  const draft = async (payload: Record<string, unknown>): Promise<StaffAnnouncementDetail> => {
    const res = await call('POST', API, { title: 'Draft', body: 'Body', ...payload });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as StaffAnnouncementDetail;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('AS-1: saving a draft delivers nothing — no recipient row, no bell entry, not listed', async () => {
    const role = await makeRole(h, []);
    const reader = await makeAdmin(h, { roleId: role.id });
    const saved = await draft({ audience: [{ kind: 'role', refId: role.id }] });
    const rows = await h
      .em()
      .getConnection()
      .execute<Array<{ n: string }>>(`select count(*) as n from staff_announcement_recipients where announcement_id = ?`, [
        saved.id,
      ]);
    expect(Number(rows[0]?.n)).toBe(0);
    expect(await announcementEntries(saved.id)).toBe(0);
    expect((await mine(reader.cookies)).items).toEqual([]);
  });

  it('AS-2: withdraw removes every recipient’s bell entry and list entry, without a new notification', async () => {
    const role = await makeRole(h, []);
    const a = await makeAdmin(h, { roleId: role.id });
    const b = await makeAdmin(h, { roleId: role.id });
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement: true });
    // One recipient has read it: their (read) bell entry goes too.
    expect((await call('POST', `${MINE}/${published.id}/open`, {}, a.cookies)).statusCode).toBe(200);
    const bellBefore = { a: (await bellOf(a.cookies)).length, b: (await bellOf(b.cookies)).length };
    expect(await announcementEntries(published.id)).toBe(2);

    const res = await call('POST', `${API}/${published.id}/withdraw`, {});
    expect(res.statusCode, res.body).toBe(200);
    const detail = res.json() as StaffAnnouncementDetail;
    expect(detail).toMatchObject({ status: 'withdrawn', version: published.version + 1 });
    expect(detail.withdrawnAt).not.toBeNull();
    expect(detail.withdrawnBy?.id).toBeTruthy();

    expect(await announcementEntries(published.id)).toBe(0);
    for (const [person, before] of [
      [a, bellBefore.a],
      [b, bellBefore.b],
    ] as const) {
      const bell = await bellOf(person.cookies);
      expect(bell).toHaveLength(before - 1);
      expect(bell.some((item) => item.subjectId === published.id)).toBe(false);
      expect((await mine(person.cookies)).items).toEqual([]);
    }

    // Opening after withdrawal is 404; acknowledging is 409 and records nothing.
    const opened = await call('POST', `${MINE}/${published.id}/open`, {}, b.cookies);
    expect(opened.statusCode, opened.body).toBe(404);
    const acked = await call('POST', `${MINE}/${published.id}/acknowledge`, {}, b.cookies);
    expect(acked.statusCode, acked.body).toBe(409);
    expect(codeOf(acked)).toBe('STAFF_ANNOUNCEMENT_WITHDRAWN');
    const stored = await h
      .em()
      .getConnection()
      .execute<Array<{ first_read_at: Date | null; acknowledged_at: Date | null }>>(
        `select first_read_at, acknowledged_at from staff_announcement_recipients where announcement_id = ? and admin_user_id = ?`,
        [published.id, b.adminUserId],
      );
    expect(stored).toEqual([{ first_read_at: null, acknowledged_at: null }]);
  });

  it('AS-2: the withdrawn report stays viewable, marked withdrawn, and frozen against later deactivation', async () => {
    const role = await makeRole(h, []);
    const reader = await makeAdmin(h, { roleId: role.id });
    const waiting = await makeAdmin(h, { roleId: role.id });
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] });
    await call('POST', `${MINE}/${published.id}/open`, {}, reader.cookies);
    expect((await call('POST', `${API}/${published.id}/withdraw`, {})).statusCode).toBe(200);

    const frozen = await report(published.id);
    expect(frozen.announcement.status).toBe('withdrawn');
    expect(frozen.announcement.withdrawnAt).not.toBeNull();
    expect(frozen.totals).toEqual({ recipients: 2, read: 1, acknowledged: null, outstanding: 1, noLongerActive: 0 });

    // Deactivated after withdrawal: the report does not move.
    await h
      .em()
      .getConnection()
      .execute(`update admin_users set status = 'inactive' where id = ?`, [waiting.adminUserId]);
    expect((await report(published.id)).totals).toEqual(frozen.totals);
  });

  it('withdraw of a draft or of a withdrawn announcement is 409 STAFF_ANNOUNCEMENT_NOT_PUBLISHED', async () => {
    const saved = await draft({ audience: [{ kind: 'everyone' }] });
    const res = await call('POST', `${API}/${saved.id}/withdraw`, {});
    expect(res.statusCode, res.body).toBe(409);
    expect(codeOf(res)).toBe('STAFF_ANNOUNCEMENT_NOT_PUBLISHED');
    expect((await call('GET', `${API}/${saved.id}`)).json()).toMatchObject({ status: 'draft', version: saved.version });

    const role = await makeRole(h, []);
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] });
    expect((await call('POST', `${API}/${published.id}/withdraw`, {})).statusCode).toBe(200);
    const again = await call('POST', `${API}/${published.id}/withdraw`, {});
    expect(again.statusCode, again.body).toBe(409);
    expect(codeOf(again)).toBe('STAFF_ANNOUNCEMENT_NOT_PUBLISHED');
  });

  it('withdraw of an unknown id is 404', async () => {
    const res = await call('POST', `${API}/00000000-0000-4000-8000-000000021200/withdraw`, {});
    expect(res.statusCode, res.body).toBe(404);
  });

  it('AS-3: the list shows title, author, status, publication date, audience and "n of m read"', async () => {
    const role = await makeRole(h, [], 'Night shift');
    const first = await makeAdmin(h, { roleId: role.id });
    const second = await makeAdmin(h, { roleId: role.id });
    await makeAdmin(h, { roleId: role.id });
    const published = await publish(h, {
      title: 'Listed',
      audience: [{ kind: 'role', refId: role.id }],
      requiresAcknowledgement: true,
    });
    await call('POST', `${MINE}/${published.id}/open`, {}, first.cookies);
    await call('POST', `${MINE}/${published.id}/acknowledge`, {}, second.cookies);
    const saved = await draft({ title: 'Unpublished', audience: [{ kind: 'everyone' }] });

    const item = await listItem(published.id);
    expect(item).toMatchObject({
      title: 'Listed',
      status: 'published',
      requiresAcknowledgement: true,
      publishedAt: published.publishedAt,
      withdrawnAt: null,
      audience: [{ kind: 'role', refId: role.id, labelSnapshot: 'Night shift' }],
      progress: { recipients: 3, read: 2, acknowledged: 1 },
    });
    expect(item?.author.id).toBe(published.author.id);
    expect(item?.author.name).toBe(published.author.name);
    expect(await listItem(saved.id)).toMatchObject({ status: 'draft', progress: null, publishedAt: null });
  });

  it('the list filters by status and pages by cursor, newest first', async () => {
    const created: string[] = [];
    for (const title of ['P1', 'P2', 'P3']) created.push((await draft({ title, audience: [{ kind: 'everyone' }] })).id);
    const first = await call('GET', `${API}?status=draft&limit=2`);
    expect(first.statusCode, first.body).toBe(200);
    const page1 = first.json() as StaffAnnouncementListResponse;
    expect(page1.items.map((i) => i.id)).toEqual([created[2], created[1]]);
    expect(page1.items.every((i) => i.status === 'draft')).toBe(true);
    expect(page1.nextCursor).not.toBeNull();
    const second = await call('GET', `${API}?status=draft&limit=2&cursor=${encodeURIComponent(page1.nextCursor as string)}`);
    expect((second.json() as StaffAnnouncementListResponse).items[0]?.id).toBe(created[0]);

    const published = (await call('GET', `${API}?status=published&limit=100`)).json() as StaffAnnouncementListResponse;
    expect(published.items.every((i) => i.status === 'published')).toBe(true);
    expect((await call('GET', `${API}?cursor=garbage`)).statusCode).toBe(400);
  });

  it('AS-4: DELETE removes a draft (204); a published or withdrawn one is 409 STAFF_ANNOUNCEMENT_NOT_DRAFT', async () => {
    const saved = await draft({ audience: [{ kind: 'everyone' }] });
    const stale = await call('DELETE', `${API}/${saved.id}?expectedVersion=${saved.version + 1}`);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(codeOf(stale)).toBe('STAFF_ANNOUNCEMENT_VERSION_CONFLICT');
    const deleted = await call('DELETE', `${API}/${saved.id}?expectedVersion=${saved.version}`);
    expect(deleted.statusCode, deleted.body).toBe(204);
    expect((await call('GET', `${API}/${saved.id}`)).statusCode).toBe(404);
    const audience = await h
      .em()
      .getConnection()
      .execute<Array<{ n: string }>>(`select count(*) as n from staff_announcement_audience_entries where announcement_id = ?`, [
        saved.id,
      ]);
    expect(Number(audience[0]?.n)).toBe(0);

    const role = await makeRole(h, []);
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] });
    const refused = await call('DELETE', `${API}/${published.id}?expectedVersion=${published.version}`);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(codeOf(refused)).toBe('STAFF_ANNOUNCEMENT_NOT_DRAFT');
    expect((await call('POST', `${API}/${published.id}/withdraw`, {})).statusCode).toBe(200);
    const withdrawn = await call('DELETE', `${API}/${published.id}?expectedVersion=${published.version + 1}`);
    expect(withdrawn.statusCode, withdrawn.body).toBe(409);
    expect(codeOf(withdrawn)).toBe('STAFF_ANNOUNCEMENT_NOT_DRAFT');
  });

  it('list, delete and withdraw need staff_announcements:manage', async () => {
    const plain = await makeAdmin(h, { roleId: (await makeRole(h, ['admin:read'])).id });
    const saved = await draft({ audience: [{ kind: 'everyone' }] });
    expect((await call('GET', API, undefined, plain.cookies)).statusCode).toBe(403);
    expect((await call('DELETE', `${API}/${saved.id}?expectedVersion=1`, undefined, plain.cookies)).statusCode).toBe(403);
    expect((await call('POST', `${API}/${saved.id}/withdraw`, {}, plain.cookies)).statusCode).toBe(403);
    expect((await call('GET', `${API}/${saved.id}`)).statusCode).toBe(200);
  });
});
