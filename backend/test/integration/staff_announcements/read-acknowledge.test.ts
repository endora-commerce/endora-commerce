import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StaffAnnouncementDetail } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ADMIN, makeAdmin, makeRole, publish, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * US2 — read and acknowledge (`specs/212-staff-announcements/spec.md` US2
 * AS-1…AS-6, FR-006–FR-008, SC-005; tasks.md T035). Opening records the first
 * read once and marks the bell entry read; "I have read it" records the
 * acknowledgement once; the bell's mark-all-read records nothing.
 */

const MINE = '/api/v1/admin/my-announcements';

interface RecipientRow {
  first_read_at: Date | null;
  acknowledged_at: Date | null;
}

interface BellItem {
  subjectType: string | null;
  subjectId: string | null;
  isRead: boolean;
}

describe('staff_announcements — read and acknowledge (US2)', () => {
  let h: BackendServerHandle;

  const open = (id: string, cookies: Record<string, string>) =>
    h.app.inject({ method: 'POST', url: `${MINE}/${id}/open`, cookies, payload: {} });
  const acknowledge = (id: string, cookies: Record<string, string>) =>
    h.app.inject({ method: 'POST', url: `${MINE}/${id}/acknowledge`, cookies, payload: {} });
  const codeOf = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;

  const row = async (announcementId: string, adminUserId: string): Promise<RecipientRow> => {
    const rows = await h
      .em()
      .getConnection()
      .execute<RecipientRow[]>(
        `select first_read_at, acknowledged_at from staff_announcement_recipients
          where announcement_id = ? and admin_user_id = ?`,
        [announcementId, adminUserId],
      );
    expect(rows).toHaveLength(1);
    return rows[0] as RecipientRow;
  };

  const openAudits = async (announcementId: string, action: string): Promise<number> =>
    (await h.auditLogService.query({ objectType: 'staff_announcement', objectId: announcementId })).filter(
      (entry) => entry.action === action,
    ).length;

  const bellEntry = async (cookies: Record<string, string>, id: string): Promise<BellItem | undefined> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/notifications?limit=100', cookies });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { items: BellItem[] }).items.find(
      (i) => i.subjectType === 'staff_announcement' && i.subjectId === id,
    );
  };

  const recipientOf = async (requiresAcknowledgement: boolean) => {
    const role = await makeRole(h, []);
    const reader = await makeAdmin(h, { roleId: role.id });
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement });
    return { role, reader, published };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('AS-1/AS-2: open answers the body, records the first read and marks the bell entry read', async () => {
    const { reader, published } = await recipientOf(false);
    expect((await bellEntry(reader.cookies, published.id))?.isRead).toBe(false);

    const res = await open(published.id, reader.cookies);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: published.id, body: 'Please read this.' });
    const stored = await row(published.id, reader.adminUserId);
    expect(stored.first_read_at).not.toBeNull();
    expect((res.json() as { firstReadAt: string }).firstReadAt).toBe(
      new Date(stored.first_read_at as Date).toISOString(),
    );
    expect((await bellEntry(reader.cookies, published.id))?.isRead).toBe(true);
  });

  it('AS-3: a re-open keeps the first date and writes no second audit entry', async () => {
    const { reader, published } = await recipientOf(false);
    const first = (await open(published.id, reader.cookies)).json() as { firstReadAt: string };
    const again = await open(published.id, reader.cookies);
    expect(again.statusCode, again.body).toBe(200);
    expect((again.json() as { firstReadAt: string }).firstReadAt).toBe(first.firstReadAt);
    expect(await openAudits(published.id, 'staff_announcement.recipient.open')).toBe(1);
  });

  it('two concurrent opens record one date', async () => {
    const { reader, published } = await recipientOf(false);
    const [a, b] = await Promise.all([open(published.id, reader.cookies), open(published.id, reader.cookies)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect((a.json() as { firstReadAt: string }).firstReadAt).toBe((b.json() as { firstReadAt: string }).firstReadAt);
    expect(await openAudits(published.id, 'staff_announcement.recipient.open')).toBe(1);
  });

  it('AS-4: acknowledge, when required, is recorded once; a second call answers the stored dates', async () => {
    const { reader, published } = await recipientOf(true);
    await open(published.id, reader.cookies);
    expect((await row(published.id, reader.adminUserId)).acknowledged_at).toBeNull();

    const first = await acknowledge(published.id, reader.cookies);
    expect(first.statusCode, first.body).toBe(200);
    const second = await acknowledge(published.id, reader.cookies);
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(await openAudits(published.id, 'staff_announcement.recipient.acknowledge')).toBe(1);
    const stored = await row(published.id, reader.adminUserId);
    expect(stored.acknowledged_at).not.toBeNull();
  });

  it('AS-5: acknowledge on an announcement that does not ask for it is 409 and records nothing', async () => {
    const { reader, published } = await recipientOf(false);
    const res = await acknowledge(published.id, reader.cookies);
    expect(res.statusCode, res.body).toBe(409);
    expect(codeOf(res)).toBe('STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED');
    expect(await row(published.id, reader.adminUserId)).toEqual({ first_read_at: null, acknowledged_at: null });
  });

  it('acknowledge before open sets both dates', async () => {
    const { reader, published } = await recipientOf(true);
    const res = await acknowledge(published.id, reader.cookies);
    expect(res.statusCode, res.body).toBe(200);
    const stored = await row(published.id, reader.adminUserId);
    expect(stored.first_read_at).not.toBeNull();
    expect(stored.acknowledged_at).not.toBeNull();
  });

  it('AS-6 / SC-005: the bell mark-all-read records no read', async () => {
    const { reader, published } = await recipientOf(true);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/notifications/mark-all-read',
      cookies: reader.cookies,
      payload: {},
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect((await bellEntry(reader.cookies, published.id))?.isRead).toBe(true);
    expect(await row(published.id, reader.adminUserId)).toEqual({ first_read_at: null, acknowledged_at: null });
  });

  it('FR-006: a non-recipient gets 404 on open and acknowledge', async () => {
    const { published } = await recipientOf(true);
    const outsider = await makeAdmin(h, { roleId: null });
    for (const res of [await open(published.id, outsider.cookies), await acknowledge(published.id, outsider.cookies)]) {
      expect(res.statusCode, res.body).toBe(404);
      expect(codeOf(res)).toBe('NOT_FOUND');
    }
  });

  it('a manager who is not a recipient gets 404 on open; a draft is 404 too', async () => {
    const { published } = await recipientOf(false);
    const res = await open(published.id, ADMIN);
    expect(res.statusCode, res.body).toBe(404);

    const draft = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/staff-announcements',
        cookies: ADMIN,
        payload: { title: 'Draft', body: 'Body', audience: [{ kind: 'everyone' }] },
      })
    ).json() as StaffAnnouncementDetail;
    expect((await open(draft.id, ADMIN)).statusCode).toBe(404);
  });

  it('an author who is a recipient stays unread until opening', async () => {
    const role = await makeRole(h, ['staff_announcements:manage']);
    const author = await makeAdmin(h, { roleId: role.id });
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] }, author.cookies);
    expect(await row(published.id, author.adminUserId)).toEqual({ first_read_at: null, acknowledged_at: null });
    expect((await bellEntry(author.cookies, published.id))?.isRead).toBe(false);
    expect((await open(published.id, author.cookies)).statusCode).toBe(200);
    expect((await row(published.id, author.adminUserId)).first_read_at).not.toBeNull();
  });

  it('a withdrawn announcement: open is 404, acknowledge is 409 STAFF_ANNOUNCEMENT_WITHDRAWN', async () => {
    const { reader, published } = await recipientOf(true);
    await h
      .em()
      .getConnection()
      .execute(
        `update staff_announcements set status = 'withdrawn', withdrawn_at = now() where id = ?`,
        [published.id],
      );
    const opened = await open(published.id, reader.cookies);
    expect(opened.statusCode, opened.body).toBe(404);
    const acked = await acknowledge(published.id, reader.cookies);
    expect(acked.statusCode, acked.body).toBe(409);
    expect(codeOf(acked)).toBe('STAFF_ANNOUNCEMENT_WITHDRAWN');
    expect(await row(published.id, reader.adminUserId)).toEqual({ first_read_at: null, acknowledged_at: null });
  });
});
