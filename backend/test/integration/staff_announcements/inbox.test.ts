import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MyStaffAnnouncementsListResponse, StaffAnnouncementDetail } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ADMIN, makeAdmin, makeRole, publish, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * US5 — My announcements (`specs/212-staff-announcements/spec.md` US5 AS-1…AS-2,
 * FR-011; tasks.md T046). The recipient's own list, independent of the bell:
 * published, non-withdrawn announcements of which the caller is a recipient,
 * newest publication first, with their read and acknowledgement state.
 */

const MINE = '/api/v1/admin/my-announcements';

interface BellItem {
  subjectType: string | null;
  subjectId: string | null;
}

describe('staff_announcements — My announcements (US5)', () => {
  let h: BackendServerHandle;

  const list = async (cookies: Record<string, string>, query = ''): Promise<MyStaffAnnouncementsListResponse> => {
    const res = await h.app.inject({ method: 'GET', url: `${MINE}${query}`, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as MyStaffAnnouncementsListResponse;
  };
  const open = (id: string, cookies: Record<string, string>) =>
    h.app.inject({ method: 'POST', url: `${MINE}/${id}/open`, cookies, payload: {} });
  const acknowledge = (id: string, cookies: Record<string, string>) =>
    h.app.inject({ method: 'POST', url: `${MINE}/${id}/acknowledge`, cookies, payload: {} });

  /** A role with one fresh member, and `count` announcements published to that role, oldest first. */
  const reader = async () => {
    const role = await makeRole(h, []);
    const person = await makeAdmin(h, { roleId: role.id });
    const announce = (title: string, requiresAcknowledgement = false): Promise<StaffAnnouncementDetail> =>
      publish(h, { title, audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement });
    return { role, person, announce };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('AS-1: lists own published announcements, newest first, with their read and acknowledgement state', async () => {
    const { person, announce } = await reader();
    const first = await announce('First');
    const second = await announce('Second', true);
    const third = await announce('Third', true);
    expect((await open(first.id, person.cookies)).statusCode).toBe(200);
    expect((await acknowledge(third.id, person.cookies)).statusCode).toBe(200);

    const mine = await list(person.cookies);
    expect(mine.items.map((item) => item.id)).toEqual([third.id, second.id, first.id]);
    expect(mine.nextCursor).toBeNull();
    expect(mine.unreadCount).toBe(1);
    const [t, s, f] = mine.items;
    expect(t).toMatchObject({ title: 'Third', requiresAcknowledgement: true, publishedAt: third.publishedAt });
    expect(t?.firstReadAt).not.toBeNull();
    expect(t?.acknowledgedAt).not.toBeNull();
    expect(s).toMatchObject({ title: 'Second', firstReadAt: null, acknowledgedAt: null });
    expect(f).toMatchObject({ title: 'First', requiresAcknowledgement: false, acknowledgedAt: null });
    expect(f?.firstReadAt).not.toBeNull();
  });

  it('filters: state=unread and state=unacknowledged; unreadCount ignores the filter', async () => {
    const { person, announce } = await reader();
    const plainRead = await announce('Plain, read');
    const plainUnread = await announce('Plain, unread');
    const ackOpened = await announce('Ack, opened', true);
    const ackDone = await announce('Ack, done', true);
    await open(plainRead.id, person.cookies);
    await open(ackOpened.id, person.cookies);
    await acknowledge(ackDone.id, person.cookies);

    const unread = await list(person.cookies, '?state=unread');
    expect(unread.items.map((item) => item.id)).toEqual([plainUnread.id]);
    expect(unread.unreadCount).toBe(1);

    const unacknowledged = await list(person.cookies, '?state=unacknowledged');
    expect(unacknowledged.items.map((item) => item.id)).toEqual([ackOpened.id]);
    expect(unacknowledged.unreadCount).toBe(1);
  });

  it('pages with an opaque cursor, without gaps or repeats', async () => {
    const { person, announce } = await reader();
    const published: string[] = [];
    for (const title of ['A', 'B', 'C', 'D', 'E']) published.push((await announce(title)).id);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: MyStaffAnnouncementsListResponse = await list(
        person.cookies,
        `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(page.items.length).toBeLessThanOrEqual(2);
      expect(page.unreadCount).toBe(5);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual([...published].reverse());
  });

  it('a malformed cursor is a 400, not a 500', async () => {
    const { person } = await reader();
    const res = await h.app.inject({ method: 'GET', url: `${MINE}?cursor=not-a-cursor`, cookies: person.cookies });
    expect(res.statusCode, res.body).toBe(400);
  });

  it('lists neither drafts, withdrawn announcements nor other people’s', async () => {
    const { role, person, announce } = await reader();
    const kept = await announce('Kept');
    const withdrawn = await announce('Withdrawn');
    await h
      .em()
      .getConnection()
      .execute(`update staff_announcements set status = 'withdrawn', withdrawn_at = now() where id = ?`, [
        withdrawn.id,
      ]);
    const draft = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/staff-announcements',
      cookies: ADMIN,
      payload: { title: 'Draft', body: 'Body', audience: [{ kind: 'role', refId: role.id }] },
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const otherRole = await makeRole(h, []);
    await makeAdmin(h, { roleId: otherRole.id });
    await publish(h, { title: 'Someone else’s', audience: [{ kind: 'role', refId: otherRole.id }] });

    const mine = await list(person.cookies);
    expect(mine.items.map((item) => item.id)).toEqual([kept.id]);
    expect(mine.unreadCount).toBe(1);

    const outsider = await makeAdmin(h, { roleId: null });
    expect((await list(outsider.cookies)).items.filter((item) => item.id === kept.id)).toEqual([]);
  });

  it('AS-2: pushed out of the bell by 51 later entries, it is still listed and openable', async () => {
    const { person, announce } = await reader();
    const announcement = await announce('Before the flood');
    const service = h.container.resolve('adminNotificationService') as {
      record(input: Record<string, unknown>): Promise<unknown>;
    };
    for (let i = 0; i < 51; i += 1) {
      await service.record({
        audience: 'admin_user',
        targetAdminUserId: person.adminUserId,
        kind: 'test.flood',
        title: `Later entry ${i}`,
        body: null,
      });
    }
    const bell = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/notifications?limit=100',
      cookies: person.cookies,
    });
    expect(bell.statusCode, bell.body).toBe(200);
    expect(
      (bell.json() as { items: BellItem[] }).items.some(
        (item) => item.subjectType === 'staff_announcement' && item.subjectId === announcement.id,
      ),
    ).toBe(false);

    const mine = await list(person.cookies);
    expect(mine.items.map((item) => item.id)).toEqual([announcement.id]);
    const opened = await open(announcement.id, person.cookies);
    expect(opened.statusCode, opened.body).toBe(200);
    expect((await list(person.cookies)).items[0]?.firstReadAt).not.toBeNull();
  });

  it('needs a signed-in administrator, and no permission code', async () => {
    const res = await h.app.inject({ method: 'GET', url: MINE });
    expect(res.statusCode).toBe(401);
    const { person } = await reader();
    expect((await h.app.inject({ method: 'GET', url: MINE, cookies: person.cookies })).statusCode).toBe(200);
  });
});
